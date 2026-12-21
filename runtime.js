import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function installationError(message, options) {
  return new Error(`dsh-image-base64 ${message}`, options)
}

/** Load DSH Desktop's local attachment provider and its installed Sharp runtime. */
export function loadRuntime() {
  let installDir = process.env.DSH_INSTALL_DIR
  if ((typeof installDir !== 'string' || installDir === '') && typeof process.resourcesPath === 'string') {
    const desktopInstall = join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
    if (existsSync(join(desktopInstall, 'package.json'))) installDir = desktopInstall
  }
  if (typeof installDir !== 'string' || installDir === '') {
    throw installationError(
      'could not locate the running DSH installation. Use the Desktop profile; '
      + 'no alternative image codec is downloaded.',
    )
  }

  const manifestPath = join(installDir, 'package.json')
  if (!existsSync(manifestPath)) {
    throw installationError('DSH_INSTALL_DIR does not contain a DSH package manifest.')
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw installationError('could not read the DSH package manifest.', { cause: error })
  }
  if (manifest?.name !== '@deepseek-ai/dsh') {
    throw installationError('DSH_INSTALL_DIR does not identify the DSH CLI installation.')
  }

  try {
    const installationRequire = createRequire(pathToFileURL(manifestPath))
    const attachmentManifest = installationRequire.resolve('@deepseek-ai/dsh-attachment-local/package.json')
    const attachmentRequire = createRequire(pathToFileURL(attachmentManifest))
    const sharp = attachmentRequire('sharp')
    const { AttachmentError } = installationRequire('@deepseek-ai/dsh-attachment')
    if (typeof sharp !== 'function' || typeof AttachmentError !== 'function') {
      throw new Error('The local attachment runtime did not export Sharp and AttachmentError.')
    }
    return { sharp, AttachmentError }
  } catch (error) {
    throw installationError(
      'requires DSH Desktop\'s local attachment provider and its installed Sharp runtime.',
      { cause: error },
    )
  }
}
