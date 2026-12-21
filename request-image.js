function abortReason(signal) {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error('Image conversion request was cancelled.', { cause: signal.reason })
}

/** One conversion shared by callers, while each caller keeps its own cancellation. */
class SharedConversion {
  constructor(task) {
    this.controller = new AbortController()
    this.waiters = 0
    this.settled = false
    try {
      this.promise = Promise.resolve(task(this.controller.signal))
    } catch (error) {
      this.promise = Promise.reject(error)
    }
    this.promise.then(
      () => { this.settled = true },
      () => { this.settled = true },
    )
    // A final waiter may cancel before observing the shared rejection.
    this.promise.catch(() => {})
  }

  wait(signal) {
    signal?.throwIfAborted()
    this.waiters += 1
    if (this.settled) {
      this.waiters -= 1
      return this.promise
    }
    if (signal === undefined) {
      return this.promise.finally(() => { this.waiters -= 1 })
    }

    let released = false
    const release = (cancelled) => {
      if (released) return
      released = true
      this.waiters -= 1
      if (cancelled && this.waiters === 0 && !this.settled) {
        this.controller.abort(abortReason(signal))
      }
    }

    return new Promise((resolve, reject) => {
      const onCallerAbort = () => {
        const reason = abortReason(signal)
        // Reject with the caller's reason before aborting the shared operation;
        // aborting dispatches the shared-signal listener synchronously.
        reject(reason)
        release(true)
      }
      const onSharedAbort = () => {
        release(false)
        reject(abortReason(this.controller.signal))
      }
      const cleanup = () => {
        signal.removeEventListener('abort', onCallerAbort)
        this.controller.signal.removeEventListener('abort', onSharedAbort)
      }
      signal.addEventListener('abort', onCallerAbort, { once: true })
      this.controller.signal.addEventListener('abort', onSharedAbort, { once: true })
      this.promise.then(
        value => {
          cleanup()
          release(false)
          resolve(value)
        },
        error => {
          cleanup()
          release(false)
          reject(error)
        },
      )
    })
  }

  abort(reason) {
    if (!this.settled && !this.controller.signal.aborted) this.controller.abort(reason)
  }
}

/** A bounded FIFO task queue with cooperative cancellation for every task. */
class ConversionQueue {
  constructor({ concurrency, maxPending, AttachmentError }) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new Error('Conversion concurrency must be a positive integer.')
    }
    if (!Number.isSafeInteger(maxPending) || maxPending < 0) {
      throw new Error('Conversion queue capacity must be a non-negative integer.')
    }
    this.concurrency = concurrency
    this.maxPending = maxPending
    this.AttachmentError = AttachmentError
    this.active = 0
    this.pending = []
    this.entries = new Set()
    this.disposed = false
    this.disposeReason = undefined
  }

  overflowError() {
    const message = 'PNG conversion queue is full; retry the request later.'
    return typeof this.AttachmentError === 'function'
      ? new this.AttachmentError(message, 'ATTACHMENT_READ_FAILED')
      : new Error(message)
  }

  removeAbortListener(entry) {
    if (entry.onAbort !== undefined) {
      entry.signal?.removeEventListener('abort', entry.onAbort)
      entry.onAbort = undefined
    }
  }

  cancel(entry, reason) {
    if (entry.settled) return
    entry.settled = true
    this.removeAbortListener(entry)
    if (entry.state === 'pending') {
      const index = this.pending.indexOf(entry)
      if (index !== -1) this.pending.splice(index, 1)
      this.entries.delete(entry)
      entry.reject(reason)
    } else if (entry.state === 'active') {
      // Keep the active slot until native work settles, so disposal cannot
      // accidentally exceed the configured native concurrency bound.
      entry.reject(reason)
    }
  }

  run(task, signal) {
    if (this.disposed) return Promise.reject(this.disposeReason)
    if (signal?.aborted) return Promise.reject(abortReason(signal))

    return new Promise((resolve, reject) => {
      const entry = {
        task,
        signal,
        resolve,
        reject,
        state: 'pending',
        settled: false,
        onAbort: undefined,
      }
      entry.onAbort = () => this.cancel(entry, abortReason(signal))
      this.entries.add(entry)
      signal?.addEventListener('abort', entry.onAbort, { once: true })

      if (this.active >= this.concurrency && this.pending.length >= this.maxPending) {
        entry.settled = true
        this.entries.delete(entry)
        this.removeAbortListener(entry)
        reject(this.overflowError())
        return
      }
      this.pending.push(entry)
      this.pump()
    })
  }

  async execute(entry) {
    try {
      if (entry.settled) return
      const value = await entry.task(entry.signal)
      if (!entry.settled) {
        entry.settled = true
        entry.resolve(value)
      }
    } catch (error) {
      if (!entry.settled) {
        entry.settled = true
        entry.reject(error)
      }
    } finally {
      if (entry.state === 'active') {
        this.active -= 1
        entry.state = 'done'
        this.entries.delete(entry)
        this.removeAbortListener(entry)
        this.pump()
      }
    }
  }

  pump() {
    if (this.disposed) return
    while (this.active < this.concurrency && this.pending.length > 0) {
      const entry = this.pending.shift()
      if (entry.settled) {
        this.entries.delete(entry)
        continue
      }
      entry.state = 'active'
      this.active += 1
      void this.execute(entry)
    }
  }

  dispose(reason) {
    if (this.disposed) return
    this.disposed = true
    this.disposeReason = reason
    for (const entry of [...this.entries]) this.cancel(entry, reason)
    this.pending.length = 0
  }
}

/**
 * Cache and coordinate PNG conversions by the provider's request variant ID.
 * DSH's local provider includes the complete route target in that ID; see the
 * README for the provider contract this cache relies on.
 */
export class RequestImageConverter {
  constructor({
    convert,
    AttachmentError,
    maxConcurrency = 2,
    maxPending = 64,
    maxCacheEntries = 32,
    maxCacheBytes = 64 * 1024 * 1024,
  }) {
    if (typeof convert !== 'function') throw new Error('A conversion function is required.')
    if (!Number.isSafeInteger(maxCacheEntries) || maxCacheEntries < 0) {
      throw new Error('Conversion cache entry limit must be a non-negative integer.')
    }
    if (!Number.isSafeInteger(maxCacheBytes) || maxCacheBytes < 0) {
      throw new Error('Conversion cache byte limit must be a non-negative integer.')
    }
    this.convert = convert
    this.maxCacheEntries = maxCacheEntries
    this.maxCacheBytes = maxCacheBytes
    this.cache = new Map()
    this.cacheBytes = 0
    this.inflight = new Map()
    this.disposed = false
    this.disposeReason = undefined
    this.queue = new ConversionQueue({ concurrency: maxConcurrency, maxPending, AttachmentError })
  }

  disposedError() {
    return this.disposeReason ?? new Error('dsh-image-base64 was unloaded during image conversion.')
  }

  cacheResult(key, result) {
    const previous = this.cache.get(key)
    if (previous !== undefined) {
      this.cache.delete(key)
      this.cacheBytes -= previous.bytes
    }
    this.cache.set(key, result)
    this.cacheBytes += result.bytes
    while (this.cache.size > 0 && (
      this.cache.size > this.maxCacheEntries || this.cacheBytes > this.maxCacheBytes
    )) {
      const oldestKey = this.cache.keys().next().value
      const oldest = this.cache.get(oldestKey)
      this.cache.delete(oldestKey)
      this.cacheBytes -= oldest.bytes
    }
  }

  start(key, image, target) {
    let request
    request = new SharedConversion(signal => this.queue.run(
      () => this.convert(image, target, signal),
      signal,
    ).then(result => {
      if (!this.disposed) this.cacheResult(key, result)
      return result
    }).finally(() => {
      if (this.inflight.get(key) === request) this.inflight.delete(key)
    }))
    this.inflight.set(key, request)
    return request
  }

  async read(image, target, signal) {
    if (this.disposed) throw this.disposedError()
    const key = String(image.variantId)
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached

    let request = this.inflight.get(key)
    if (request?.controller.signal.aborted) {
      this.inflight.delete(key)
      request = undefined
    }
    if (request === undefined) request = this.start(key, image, target)

    const result = await request.wait(signal)
    // Disposal may race a just-resolved conversion. Never return or cache a
    // stale result after the plugin's effect has been torn down.
    if (this.disposed) throw this.disposedError()
    return result
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.disposeReason = new Error('dsh-image-base64 was unloaded during image conversion.')
    this.cache.clear()
    this.cacheBytes = 0
    for (const request of this.inflight.values()) request.abort(this.disposeReason)
    this.inflight.clear()
    this.queue.dispose(this.disposeReason)
  }
}
