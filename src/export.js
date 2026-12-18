import { scrub, verifyClean } from './vendor/exif/index.js';
import { createWorkCanvas, renderFlattenedCanvas } from './redactor.js';

export const EXPORT_QUALITY = Object.freeze({
  'image/jpeg': 0.88,
  'image/webp': 0.9
});

const MIME_TO_EXTENSION = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
});

/**
 * Build a deterministic tabular timestamped filename for redacted downloads.
 * @param {'png' | 'jpg' | 'webp'} extension
 * @param {Date} [now]
 * @returns {string}
 */
export function buildRedactedFilename(extension, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds())
  ].join('');
  return `redacted-${stamp}.${extension}`;
}

/**
 * Encode an OffscreenCanvas or HTMLCanvasElement to a Blob.
 */
export async function encodeCanvasToBlob(canvas, mimeType, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    const opts = typeof quality === 'number' ? { type: mimeType, quality } : { type: mimeType };
    return canvas.convertToBlob(opts);
  }

  if (typeof canvas.toBlob === 'function') {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error(`Canvas encoding failed for ${mimeType}`));
        },
        mimeType,
        quality
      );
    });
  }

  throw new TypeError('Provided canvas does not support convertToBlob() or toBlob()');
}

function compositeOpaqueForJpeg(flattenedCanvas) {
  const opaque = createWorkCanvas(flattenedCanvas.width, flattenedCanvas.height);
  const ctx = opaque.getContext('2d');
  ctx.fillStyle = '#0D0F11';
  ctx.fillRect(0, 0, opaque.width, opaque.height);
  ctx.drawImage(flattenedCanvas, 0, 0);
  return opaque;
}

/**
 * Flatten redactions at 1:1 native pixel resolution, detect iOS Safari WebP fallback,
 * strip all metadata via @codin-gg/exif scrub(), and enforce verifyClean({ allowOrientationOnly: false }).
 */
export async function exportCleanImage({
  sourceBitmap,
  sourcePixels = null,
  regions = [],
  requestedMime = 'image/png',
  flattenedCanvas = null,
  scrubFn = scrub,
  verifyCleanFn = verifyClean,
  now = new Date()
}) {
  const normalizedRequest = MIME_TO_EXTENSION[requestedMime] ? requestedMime : 'image/png';
  const quality = EXPORT_QUALITY[normalizedRequest];

  let targetCanvas =
    flattenedCanvas || renderFlattenedCanvas(sourceBitmap, regions, sourcePixels);

  if (!flattenedCanvas && normalizedRequest === 'image/jpeg') {
    targetCanvas = compositeOpaqueForJpeg(targetCanvas);
  }

  const encodedBlob = await encodeCanvasToBlob(targetCanvas, normalizedRequest, quality);
  const actualBlobType = (encodedBlob.type || '').toLowerCase();

  // iOS Safari silently returns image/png when requestedMime === 'image/webp'
  let effectiveMime = normalizedRequest;
  let webpFallbackUsed = false;
  if (normalizedRequest === 'image/webp' && actualBlobType !== 'image/webp') {
    webpFallbackUsed = true;
    effectiveMime = 'image/png';
  } else if (MIME_TO_EXTENSION[actualBlobType]) {
    effectiveMime = actualBlobType;
  }

  // Never call fetch() (connect-src 'none' blocks blob: fetch)
  const rawBytes = new Uint8Array(await encodedBlob.arrayBuffer());

  const scrubbed = scrubFn(rawBytes, {
    preserveOrientation: false,
    preserveColorProfile: true
  });

  const verification = verifyCleanFn(scrubbed.data, {
    allowOrientationOnly: false
  });

  if (!verification || verification.clean !== true) {
    const reasons =
      verification && Array.isArray(verification.violations) && verification.violations.length > 0
        ? verification.violations.join(', ')
        : 'unverified metadata state';
    throw new Error(`Zero-EXIF export gate rejected output (${reasons})`);
  }

  const extension = MIME_TO_EXTENSION[effectiveMime] || 'png';
  const cleanBlob = new Blob([scrubbed.data], { type: effectiveMime });

  return {
    blob: cleanBlob,
    bytes: scrubbed.data,
    mime: effectiveMime,
    extension,
    filename: buildRedactedFilename(extension, now),
    webpFallbackUsed,
    removedBytes: scrubbed.removedBytes,
    verification
  };
}
