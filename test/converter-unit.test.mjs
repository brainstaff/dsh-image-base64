import assert from 'node:assert/strict'
import test from 'node:test'

import { convertWebpRequestImage } from '../converter.js'

class TestAttachmentError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'AttachmentError'
    this.code = code
  }
}

function makeImage(overrides = {}) {
  return {
    variantId: `sha256:${'c'.repeat(64)}`,
    attachment: {},
    data: new Uint8Array([1]),
    mediaType: 'image/webp',
    bytes: 1,
    width: 10,
    height: 6,
    depth: 'uchar',
    space: 'srgb',
    hasAlpha: true,
    ...overrides,
  }
}

function makeTarget(image, overrides = {}) {
  return {
    width: image.width,
    height: image.height,
    maxImageBytes: 100,
    imageTargetBytes: 75,
    ...overrides,
  }
}

function fakeSharpFor(image, bytesFor = () => 50) {
  const resized = []
  function fakeSharp() {
    let width = image.width
    let height = image.height
    const pipeline = {
      toColourspace() { return pipeline },
      resize(options) {
        const edge = options.width ?? options.height
        width = edge
        height = Math.max(1, Math.round(edge * image.height / image.width))
        resized.push({ ...options })
        return pipeline
      },
      png() { return pipeline },
      async toBuffer() {
        const bytes = bytesFor({ width, height })
        return { data: new Uint8Array(bytes), info: { width, height, channels: 4 } }
      },
    }
    return pipeline
  }
  return { fakeSharp, resized }
}

test('passes non-WebP request images through by identity', async () => {
  const image = { mediaType: 'image/png' }
  const result = await convertWebpRequestImage(image, {}, () => {
    throw new Error('codec should not be called')
  })
  assert.strictEqual(result, image)
})

test('uses long-edge-only source geometry for every shrink step', async () => {
  const image = makeImage()
  const { fakeSharp, resized } = fakeSharpFor(image, ({ width }) => width >= 6 ? 101 : 50)
  const result = await convertWebpRequestImage(
    image,
    makeTarget(image),
    fakeSharp,
    undefined,
    TestAttachmentError,
  )
  assert.deepEqual(resized, [
    { width: 9, withoutEnlargement: true },
    { width: 8, withoutEnlargement: true },
    { width: 7, withoutEnlargement: true },
    { width: 6, withoutEnlargement: true },
    { width: 5, withoutEnlargement: true },
  ])
  assert.equal(result.width, 5)
  assert.equal(result.height, 3)
})

test('preserves an impossible byte limit as an attachment error', async () => {
  const image = makeImage({ width: 1, height: 1 })
  const { fakeSharp } = fakeSharpFor(image, () => 2)
  await assert.rejects(
    convertWebpRequestImage(
      image,
      makeTarget(image, { maxImageBytes: 1, imageTargetBytes: 1 }),
      fakeSharp,
      undefined,
      TestAttachmentError,
    ),
    error => error instanceof TestAttachmentError && error.code === 'IMAGE_REQUEST_TOO_LARGE',
  )
})

test('keeps the preferred byte target as a preference', async () => {
  const image = makeImage({ width: 64, height: 48 })
  const { fakeSharp } = fakeSharpFor(image, () => 80)
  const result = await convertWebpRequestImage(
    image,
    makeTarget(image, { imageTargetBytes: 1 }),
    fakeSharp,
    undefined,
    TestAttachmentError,
  )
  assert.equal(result.width, image.width)
  assert.equal(result.height, image.height)
  assert.equal(result.bytes, 80)
})

test('wraps codec failures in a stable attachment error', async () => {
  const image = makeImage()
  const cause = new Error('codec failed')
  await assert.rejects(
    convertWebpRequestImage(image, makeTarget(image), () => {
      throw cause
    }, undefined, TestAttachmentError),
    error => error instanceof TestAttachmentError
      && error.code === 'ATTACHMENT_WRITE_FAILED'
      && error.cause === cause,
  )
})

test('preserves the caller abort reason', async () => {
  const image = makeImage()
  const controller = new AbortController()
  const reason = new Error('stop conversion')
  controller.abort(reason)
  await assert.rejects(
    convertWebpRequestImage(
      image,
      makeTarget(image),
      () => { throw new Error('codec should not be called') },
      controller.signal,
      TestAttachmentError,
    ),
    error => error === reason,
  )
})

test('rejects invalid byte targets with a stable attachment error', async () => {
  const image = makeImage()
  await assert.rejects(
    convertWebpRequestImage(
      image,
      makeTarget(image, { imageTargetBytes: 0 }),
      () => { throw new Error('codec should not be called') },
      undefined,
      TestAttachmentError,
    ),
    error => error instanceof TestAttachmentError && error.code === 'INVALID_ATTACHMENT_REF',
  )
})
