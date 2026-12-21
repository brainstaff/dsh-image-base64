import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import { apply } from '../index.js'

function loadSharp() {
  const installationRequire = createRequire(pathToFileURL(join(process.env.DSH_INSTALL_DIR, 'package.json')))
  const manifest = installationRequire.resolve('@deepseek-ai/dsh-attachment-local/package.json')
  return createRequire(pathToFileURL(manifest))('sharp')
}

const sharp = loadSharp()
const installationRequire = createRequire(pathToFileURL(join(process.env.DSH_INSTALL_DIR, 'package.json')))
const { Context } = await import(pathToFileURL(installationRequire.resolve('@deepseek-ai/cordis')).href)
const { default: LocalAttachmentStore } = await import(
  pathToFileURL(installationRequire.resolve('@deepseek-ai/dsh-attachment-local')).href
)

async function makeAlphaWebp() {
  return sharp({
    create: {
      width: 64,
      height: 48,
      channels: 4,
      background: { r: 20, g: 100, b: 220, alpha: 0.5 },
    },
  }).webp({ quality: 80 }).toBuffer()
}

test('real local attachment provider converts only the request version', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-image-base64-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new LocalAttachmentStore(new Context(), { dshHome: root })
  const source = await makeAlphaWebp()
  const ref = await store.saveImage({ data: new Uint8Array(source), mediaType: 'image/webp', name: 'alpha.webp' })
  assert.equal(ref.mediaType, 'image/webp')
  const target = {
    width: ref.width,
    height: ref.height,
    maxImageBytes: 1024 * 1024,
    imageTargetBytes: 512 * 1024,
  }

  const original = await store.readImageRequest(ref, target)
  assert.equal(original.mediaType, 'image/webp')
  const ctx = { attachments: store, effect(setup) { return setup() } }
  const dispose = apply(ctx)
  try {
    const converted = await store.readImageRequest(ref, target)
    assert.equal(converted.mediaType, 'image/png')
    assert.equal(converted.hasAlpha, true)
    assert.equal(converted.attachment.attachmentId, ref.attachmentId)
    assert.ok(converted.bytes <= target.maxImageBytes)
  } finally {
    dispose()
  }
  const restored = await store.readImageRequest(ref, target)
  assert.equal(restored.mediaType, 'image/webp')
})

test('keeps route-specific request variants in separate cache entries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-image-base64-targets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new LocalAttachmentStore(new Context(), { dshHome: root })
  const source = await makeAlphaWebp()
  const ref = await store.saveImage({ data: new Uint8Array(source), mediaType: 'image/webp', name: 'alpha.webp' })
  const smallTarget = {
    width: 32,
    height: 24,
    maxImageBytes: 1024 * 1024,
    imageTargetBytes: 512 * 1024,
  }
  const largeTarget = {
    width: 64,
    height: 48,
    maxImageBytes: 1024 * 1024,
    imageTargetBytes: 512 * 1024,
  }
  const ctx = { attachments: store, effect(setup) { return setup() } }
  const dispose = apply(ctx)
  try {
    const small = await store.readImageRequest(ref, smallTarget)
    const large = await store.readImageRequest(ref, largeTarget)
    assert.equal(small.mediaType, 'image/png')
    assert.equal(large.mediaType, 'image/png')
    assert.notEqual(small.variantId, large.variantId)
    assert.ok(small.width <= smallTarget.width)
    assert.ok(large.width <= largeTarget.width)
    assert.strictEqual(await store.readImageRequest(ref, smallTarget), small)
  } finally {
    dispose()
  }
})

test('unloading restores the method through the real Cordis context proxy', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-image-base64-proxy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  const store = new LocalAttachmentStore(ctx, { dshHome: root })
  const source = await makeAlphaWebp()
  const ref = await store.saveImage({ data: new Uint8Array(source), mediaType: 'image/webp', name: 'alpha.webp' })
  const target = {
    width: ref.width,
    height: ref.height,
    maxImageBytes: 1024 * 1024,
    imageTargetBytes: 512 * 1024,
  }

  // ctx.attachments is a traceable Cordis proxy, which returns a fresh wrapper
  // for each method read. The plugin must still be able to restore the service.
  const dispose = apply(ctx)
  try {
    const converted = await ctx.attachments.readImageRequest(ref, target)
    assert.equal(converted.mediaType, 'image/png')
    assert.equal(Object.hasOwn(store, 'readImageRequest'), true)
  } finally {
    await dispose()
  }
  assert.equal(Object.hasOwn(store, 'readImageRequest'), false)
  const restored = await ctx.attachments.readImageRequest(ref, target)
  assert.equal(restored.mediaType, 'image/webp')
})
