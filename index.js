import { convertWebpRequestImage } from './converter.js'
import { RequestImageConverter } from './request-image.js'
import { loadRuntime } from './runtime.js'

export const inject = ['attachments']

/**
 * Decorate the final request-image boundary without changing durable attachments
 * or session history. The original method is restored when this plugin unloads.
 */
export function apply(ctx) {
  return ctx.effect(() => {
    const service = ctx.attachments
    const original = service.readImageRequest
    if (typeof original !== 'function') {
      throw new Error('dsh-image-base64 requires DSH Desktop\'s local attachments provider with readImageRequest().')
    }

    const { sharp, AttachmentError } = loadRuntime()
    const ownDescriptor = Object.getOwnPropertyDescriptor(service, 'readImageRequest')
    if (ownDescriptor !== undefined && !ownDescriptor.writable) {
      throw new Error('dsh-image-base64 cannot decorate a non-writable readImageRequest method.')
    }

    const conversions = new RequestImageConverter({
      convert: (image, target, signal) => convertWebpRequestImage(
        image, target, sharp, signal, AttachmentError,
      ),
      AttachmentError,
    })

    async function readImageRequest(ref, target, signal) {
      const image = await original.call(this, ref, target, signal)
      if (image.mediaType !== 'image/webp') return image
      return conversions.read(image, target, signal)
    }

    if (ownDescriptor === undefined) {
      Object.defineProperty(service, 'readImageRequest', {
        configurable: true,
        enumerable: false,
        writable: true,
        value: readImageRequest,
      })
    } else {
      service.readImageRequest = readImageRequest
    }

    return () => {
      conversions.dispose()
      // ctx.attachments is a Cordis traceable proxy: reading the method returns a
      // fresh wrapper, so compare the descriptor on the underlying service
      // instance instead of comparing the function identity through the proxy.
      const current = Object.getOwnPropertyDescriptor(service, 'readImageRequest')
      if (current === undefined || current.value !== readImageRequest) return
      if (ownDescriptor === undefined) {
        delete service.readImageRequest
      } else {
        Object.defineProperty(service, 'readImageRequest', ownDescriptor)
      }
    }
  })
}
