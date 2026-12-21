import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadRuntime } from '../runtime.js'

async function withInstallDir(t, manifest) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-image-base64-runtime-'))
  const previous = process.env.DSH_INSTALL_DIR
  process.env.DSH_INSTALL_DIR = root
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_INSTALL_DIR
    else process.env.DSH_INSTALL_DIR = previous
    await rm(root, { recursive: true, force: true })
  })
  if (manifest !== undefined) {
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest))
  }
  return root
}

test('rejects an installation directory without a package manifest', async (t) => {
  await withInstallDir(t)
  assert.throws(() => loadRuntime(), /does not contain a DSH package manifest/)
})

test('rejects a package manifest from a different installation', async (t) => {
  await withInstallDir(t, { name: 'some-other-package' })
  assert.throws(() => loadRuntime(), /does not identify the DSH CLI installation/)
})

test('rejects an empty package manifest', async (t) => {
  await withInstallDir(t, null)
  assert.throws(() => loadRuntime(), /does not identify the DSH CLI installation/)
})
