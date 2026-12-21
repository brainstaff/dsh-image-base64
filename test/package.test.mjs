import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

test('published files include runtime modules and exclude tests', () => {
  for (const file of ['index.js', 'converter.js', 'request-image.js', 'runtime.js', 'LICENSE']) {
    assert.ok(manifest.files.includes(file), `${file} is missing from the package whitelist`)
  }
  assert.ok(!manifest.files.includes('test'))
  assert.ok(!manifest.files.some(file => file.startsWith('test/')))
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.homepage, 'https://github.com/brainstaff/dsh-image-base64')
  assert.equal(manifest.repository.url, 'git+https://github.com/brainstaff/dsh-image-base64.git')
})
