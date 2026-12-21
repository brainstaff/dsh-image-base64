import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import { apply } from '../index.js'
import { convertWebpRequestImage } from '../converter.js'

const installationRequire = createRequire(pathToFileURL(join(process.env.DSH_INSTALL_DIR, 'package.json')))
const { AttachmentError } = installationRequire('@deepseek-ai/dsh-attachment')

function loadSharp() {
  const manifest = installationRequire.resolve('@deepseek-ai/dsh-attachment-local/package.json')
  return createRequire(pathToFileURL(manifest))('sharp')
}

const sharp = loadSharp()

async function makeWebp({ width = 64, height = 48, noise = false } = {}) {
  let data
  if (noise) {
    const raw = Buffer.alloc(width * height * 4)
    let state = 0x9e3779b9
    for (let i = 0; i < raw.length; i++) {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      raw[i] = state & 255
    }
    data = await sharp(raw, { raw: { width, height, channels: 4 } })
      .webp({ quality: 80 })
      .toBuffer()
  } else {
    data = await sharp({
      create: {
        width,
        height,
        channels: 4,
        background: { r: 20, g: 100, b: 220, alpha: 0.5 },
      },
    })
      .webp({ quality: 80 })
      .toBuffer()
  }
  return {
    variantId: `sha256:${'a'.repeat(64)}`,
    attachment: { attachmentId: `sha256:${'b'.repeat(64)}` },
    data: new Uint8Array(data),
    mediaType: 'image/webp',
    bytes: data.length,
    width,
    height,
    depth: 'uchar',
    space: 'srgb',
    hasAlpha: true,
  }
}

function targetFor(image, maxImageBytes = 1024 * 1024) {
  return {
    width: image.width,
    height: image.height,
    maxImageBytes,
    imageTargetBytes: Math.floor(maxImageBytes * 0.75),
  }
}

test('converts alpha WebP to PNG with a fresh variant id', async () => {
  const image = await makeWebp()
  const target = targetFor(image)
  const result = await convertWebpRequestImage(image, target, sharp, undefined, AttachmentError)
  assert.equal(result.mediaType, 'image/png')
  assert.equal(result.hasAlpha, true)
  assert.equal(result.width, image.width)
  assert.equal(result.height, image.height)
  assert.notEqual(result.variantId, image.variantId)
  assert.equal(result.attachment, image.attachment)
  assert.ok(result.bytes <= target.maxImageBytes)
  assert.deepEqual([...result.data.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
})

test('shrinks lossless PNG output to the hard byte limit', async () => {
  const image = await makeWebp({ width: 128, height: 96, noise: true })
  const target = targetFor(image, 16 * 1024)
  const resizeOptions = []
  function recordingSharp(...args) {
    const pipeline = sharp(...args)
    const resize = pipeline.resize.bind(pipeline)
    pipeline.resize = (options) => {
      resizeOptions.push(options)
      return resize(options)
    }
    return pipeline
  }
  const result = await convertWebpRequestImage(image, target, recordingSharp, undefined, AttachmentError)
  assert.equal(result.mediaType, 'image/png')
  assert.ok(result.bytes <= target.maxImageBytes, `${result.bytes} exceeds ${target.maxImageBytes}`)
  assert.ok(Math.max(result.width, result.height) < image.width)
  assert.ok(resizeOptions.length > 0)
  for (const options of resizeOptions) {
    assert.equal(options.fit, undefined)
    assert.equal(Number(options.width !== undefined) + Number(options.height !== undefined), 1)
  }
  const metadata = await sharp(result.data).metadata()
  assert.equal(result.width, metadata.width)
  assert.equal(result.height, metadata.height)
})

test('decorator converts requests and restores a prototype method on cleanup', async () => {
  const image = await makeWebp()
  const target = targetFor(image)
  const prototype = {
    async readImageRequest() {
      return image
    },
  }
  const service = Object.create(prototype)
  const ctx = { attachments: service, effect(setup) { return setup() } }
  const dispose = apply(ctx)
  assert.equal(Object.hasOwn(service, 'readImageRequest'), true)
  const result = await service.readImageRequest({}, target)
  assert.equal(result.mediaType, 'image/png')
  dispose()
  assert.equal(Object.hasOwn(service, 'readImageRequest'), false)
  assert.equal(service.readImageRequest, prototype.readImageRequest)
})
