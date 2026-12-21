import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'

test('locates the Desktop installation without DSH_INSTALL_DIR', async () => {
  const previous = process.env.DSH_INSTALL_DIR
  delete process.env.DSH_INSTALL_DIR
  let dispose
  try {
    const image = { mediaType: 'image/png' }
    const service = { async readImageRequest() { return image } }
    dispose = apply({ attachments: service, effect(setup) { return setup() } })
    assert.equal(await service.readImageRequest(), image)
  } finally {
    dispose?.()
    if (previous === undefined) delete process.env.DSH_INSTALL_DIR
    else process.env.DSH_INSTALL_DIR = previous
  }
})
