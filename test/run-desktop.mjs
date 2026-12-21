import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const testDirectory = new URL('./', import.meta.url)
const packageDirectory = fileURLToPath(new URL('../', import.meta.url))
const executable = process.env.DSH_NODE_EXECUTABLE
  ?? (process.versions.electron ? process.execPath : undefined)

if (executable === undefined) {
  console.error('DSH_NODE_EXECUTABLE is required to run the Desktop test suite.')
  process.exitCode = 1
} else {
  const names = (await readdir(testDirectory))
    .filter(name => name.endsWith('.test.mjs'))
    .sort()
  const files = names.map(name => fileURLToPath(new URL(name, testDirectory)))
  const child = spawn(executable, ['--test', ...files], {
    cwd: packageDirectory,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
  })
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (signal !== null) {
        console.error(`Desktop test process terminated by ${signal}.`)
        resolve(1)
      } else {
        resolve(code ?? 1)
      }
    })
  }).catch(error => {
    console.error(error)
    return 1
  })
  process.exitCode = exitCode
}
