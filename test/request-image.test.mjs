import assert from 'node:assert/strict'
import test from 'node:test'

import { RequestImageConverter } from '../request-image.js'

class TestAttachmentError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'AttachmentError'
    this.code = code
  }
}

function makeImage(id) {
  return { variantId: `sha256:${id}`, mediaType: 'image/webp' }
}

function makeTarget(overrides = {}) {
  return {
    width: 64,
    height: 48,
    maxImageBytes: 1000,
    imageTargetBytes: 750,
    ...overrides,
  }
}

function makeResult(image, bytes = 10) {
  return { ...image, mediaType: 'image/png', bytes, data: new Uint8Array(bytes) }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function flush() {
  return new Promise(resolve => setImmediate(resolve))
}

function createConverter(convert, options = {}) {
  return new RequestImageConverter({
    convert,
    AttachmentError: TestAttachmentError,
    ...options,
  })
}

test('shares in-flight conversions and reuses fulfilled cache entries', async (t) => {
  const gate = deferred()
  let calls = 0
  const converter = createConverter(async image => {
    calls += 1
    await gate.promise
    return makeResult(image)
  })
  t.after(() => converter.dispose())
  const image = makeImage('a'.repeat(64))

  const first = converter.read(image, makeTarget())
  const second = converter.read(image, makeTarget())
  assert.equal(calls, 1)
  gate.resolve()
  const [firstResult, secondResult] = await Promise.all([first, second])
  assert.strictEqual(firstResult, secondResult)

  const cached = await converter.read(image, makeTarget())
  assert.strictEqual(cached, firstResult)
  assert.equal(calls, 1)
})

test('keeps caller cancellation independent for a shared conversion', async (t) => {
  const gate = deferred()
  let calls = 0
  const converter = createConverter(async image => {
    calls += 1
    await gate.promise
    return makeResult(image)
  })
  t.after(() => converter.dispose())
  const image = makeImage('b'.repeat(64))
  const controller = new AbortController()

  const first = converter.read(image, makeTarget(), controller.signal)
  const second = converter.read(image, makeTarget())
  const firstRejected = assert.rejects(first, /cancel first/)
  controller.abort(new Error('cancel first'))
  await firstRejected
  assert.equal(calls, 1)

  gate.resolve()
  const result = await second
  assert.equal(result.mediaType, 'image/png')
  assert.equal(calls, 1)
})

test('bounds native conversion concurrency', async (t) => {
  const pending = []
  let active = 0
  let maxActive = 0
  let calls = 0
  const converter = createConverter(async image => {
    calls += 1
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise(resolve => pending.push({ image, resolve }))
    active -= 1
    return makeResult(image)
  }, { maxConcurrency: 2, maxPending: 4 })
  t.after(() => converter.dispose())
  const images = ['c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64)].map(makeImage)

  const reads = images.map(image => converter.read(image, makeTarget()))
  assert.equal(calls, 2)
  assert.equal(maxActive, 2)
  pending[0].resolve()
  await flush()
  assert.equal(calls, 3)
  pending[1].resolve()
  pending[2].resolve()
  await Promise.all(reads)
  assert.equal(maxActive, 2)
})

test('bounds pending work and cancels a queued caller', async (t) => {
  const gate = deferred()
  let calls = 0
  const converter = createConverter(async image => {
    calls += 1
    await gate.promise
    return makeResult(image)
  }, { maxConcurrency: 1, maxPending: 1 })
  t.after(() => converter.dispose())
  const controller = new AbortController()

  const first = converter.read(makeImage('f'.repeat(64)), makeTarget())
  const second = converter.read(makeImage('0'.repeat(64)), makeTarget(), controller.signal)
  const overflow = converter.read(makeImage('1'.repeat(64)), makeTarget())
  await assert.rejects(
    overflow,
    error => error instanceof TestAttachmentError && error.code === 'ATTACHMENT_READ_FAILED',
  )

  const secondRejected = assert.rejects(second, /cancel queued/)
  controller.abort(new Error('cancel queued'))
  await secondRejected
  gate.resolve()
  await first
  await flush()
  assert.equal(calls, 1)
})

test('disposal rejects active and queued work without caching stale results', async (t) => {
  const gate = deferred()
  let calls = 0
  const converter = createConverter(async image => {
    calls += 1
    await gate.promise
    return makeResult(image)
  }, { maxConcurrency: 1, maxPending: 2 })
  t.after(() => converter.dispose())

  const first = converter.read(makeImage('2'.repeat(64)), makeTarget())
  const second = converter.read(makeImage('3'.repeat(64)), makeTarget())
  const firstRejected = assert.rejects(first, /unloaded/)
  const secondRejected = assert.rejects(second, /unloaded/)
  converter.dispose()
  await Promise.all([firstRejected, secondRejected])

  gate.resolve()
  await flush()
  assert.equal(calls, 1)
  assert.equal(converter.cache.size, 0)
  await assert.rejects(converter.read(makeImage('2'.repeat(64)), makeTarget()), /unloaded/)
})

test('evicts the oldest entries at the cache entry limit', async (t) => {
  let calls = 0
  const converter = createConverter(async image => {
    calls += 1
    return makeResult(image)
  }, { maxCacheEntries: 2 })
  t.after(() => converter.dispose())
  const images = ['4'.repeat(64), '5'.repeat(64), '6'.repeat(64)].map(makeImage)

  await converter.read(images[0], makeTarget())
  await converter.read(images[1], makeTarget())
  await converter.read(images[2], makeTarget())
  assert.equal(converter.cache.size, 2)
  await converter.read(images[0], makeTarget())
  assert.equal(calls, 4)
  assert.equal(converter.cache.size, 2)
})

test('evicts entries when the cache byte limit is exceeded', async (t) => {
  const converter = createConverter(async image => makeResult(image), {
    maxCacheEntries: 10,
    maxCacheBytes: 25,
  })
  t.after(() => converter.dispose())
  const images = ['7'.repeat(64), '8'.repeat(64), '9'.repeat(64)].map(makeImage)

  for (const image of images) await converter.read(image, makeTarget())
  assert.equal(converter.cache.size, 2)
  assert.equal(converter.cacheBytes, 20)
})
