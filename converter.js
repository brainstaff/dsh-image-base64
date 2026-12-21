import { createHash } from 'node:crypto'

const PNG_TRANSFORM_VERSION = 'dsh-image-base64-png-v1-srgb-compression9'
const MIN_SHRINK_FACTOR = 1.1
const BYTE_HEADROOM = 0.95

function convertedVariantId(source) {
  const digest = createHash('sha256')
    .update(String(source))
    .update(`\0${PNG_TRANSFORM_VERSION}`)
    .digest('hex')
  return `sha256:${digest}`
}

async function encodePng(sharp, image, longEdge, signal) {
  signal?.throwIfAborted()
  let pipeline = sharp(image.data, { failOn: 'error', limitInputPixels: false }).toColourspace('srgb')
  if (longEdge < Math.max(image.width, image.height)) {
    // Match DSH's request pipeline: constrain only the source long edge and
    // let Sharp derive the other dimension instead of fitting two rounded sizes.
    const longEdgeDimension = image.width >= image.height
      ? { width: longEdge }
      : { height: longEdge }
    pipeline = pipeline.resize({
      ...longEdgeDimension,
      withoutEnlargement: true,
    })
  }
  const { data, info } = await pipeline.png({
    compressionLevel: 9,
    adaptiveFiltering: true,
    palette: false,
  }).toBuffer({ resolveWithObject: true })
  signal?.throwIfAborted()
  return {
    data: new Uint8Array(data),
    width: info.width,
    height: info.height,
    hasAlpha: info.channels === 4,
  }
}

function resultFor(image, variantId, encoded) {
  return {
    ...image,
    variantId,
    data: encoded.data,
    mediaType: 'image/png',
    bytes: encoded.data.byteLength,
    width: encoded.width,
    height: encoded.height,
    hasAlpha: encoded.hasAlpha,
  }
}

function imageTooLarge(target, AttachmentError) {
  return new AttachmentError(
    `PNG request image still exceeds the ${target.maxImageBytes}-byte limit at 1x1 pixels.`,
    'IMAGE_REQUEST_TOO_LARGE',
  )
}

function validateTarget(target, AttachmentError) {
  const positiveInteger = value => Number.isSafeInteger(value) && value > 0
  if (!target
    || !positiveInteger(target.width)
    || !positiveInteger(target.height)
    || !positiveInteger(target.maxImageBytes)
    || !positiveInteger(target.imageTargetBytes)
    || target.imageTargetBytes > target.maxImageBytes) {
    throw new AttachmentError(
      'PNG conversion requires positive integer request dimensions and byte limits, '
      + 'with imageTargetBytes no greater than maxImageBytes.',
      'INVALID_ATTACHMENT_REF',
    )
  }
}

/**
 * Convert one final DSH request image from WebP to PNG while preserving its
 * durable source reference and enforcing the route's hard encoded-byte cap.
 * PNG is lossless relative to the decoded WebP pixels; it cannot restore quality
 * already lost by WebP encoding. Oversized output is reduced by long edge instead
 * of lossy quality. The preferred target is validated but remains a preference:
 * only the hard maxImageBytes cap forces resizing.
 */
export async function convertWebpRequestImage(image, target, sharp, signal, AttachmentError) {
  if (image.mediaType !== 'image/webp') return image
  validateTarget(target, AttachmentError)

  const variantId = convertedVariantId(image.variantId)
  let longEdge = Math.max(image.width, image.height)

  try {
    for (;;) {
      const encoded = await encodePng(sharp, image, longEdge, signal)
      if (encoded.data.byteLength <= target.maxImageBytes) {
        return resultFor(image, variantId, encoded)
      }

      if (longEdge === 1) throw imageTooLarge(target, AttachmentError)
      // Sharp may round the derived short edge differently from our request.
      // Use its actual output for the next ratio while guaranteeing progress.
      const actualLongEdge = Math.max(encoded.width, encoded.height)
      const divisor = Math.max(
        MIN_SHRINK_FACTOR,
        Math.sqrt(encoded.data.byteLength / (BYTE_HEADROOM * target.maxImageBytes)),
      )
      longEdge = Math.max(1, Math.min(
        longEdge - 1,
        actualLongEdge - 1,
        Math.floor(actualLongEdge / divisor),
      ))
    }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error
    if (error instanceof AttachmentError) throw error
    throw new AttachmentError(
      'Could not convert the WebP request image to PNG.',
      'ATTACHMENT_WRITE_FAILED',
      { cause: error },
    )
  }
}
