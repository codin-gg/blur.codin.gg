import { inspect } from './vendor/exif/index.js';

function hasLeakFlag(leakFlags, name) {
  if (!leakFlags) return false;
  if (Array.isArray(leakFlags)) {
    return leakFlags.includes(name);
  }
  if (typeof leakFlags === 'object') {
    return Boolean(leakFlags[name]);
  }
  return false;
}

function getTrailingByteCount(trailingData) {
  if (typeof trailingData === 'number') return trailingData;
  if (trailingData && typeof trailingData === 'object') {
    return Number(trailingData.byteLength || trailingData.length || 0);
  }
  return 0;
}

/**
 * Format an @codin-gg/exif inspect() report into a concise telemetry badge string.
 * @param {ReturnType<typeof inspect>} report
 * @returns {{ label: string, state: 'clean' | 'dirty' }}
 */
export function formatExifAuditSummary(report) {
  if (!report || report.format === 'unknown') {
    return { label: 'UNVERIFIED FORMAT', state: 'dirty' };
  }

  const tags = [];
  const hasGps = hasLeakFlag(report.leakFlags, 'gps') || Boolean(report.exif && report.exif.hasGps);
  const hasThumb = Boolean(report.thumbnail) || hasLeakFlag(report.leakFlags, 'thumbnail');
  const hasXmp = Boolean(report.xmp) || hasLeakFlag(report.leakFlags, 'xmp');
  const hasIptc = hasLeakFlag(report.leakFlags, 'iptc');
  const hasText =
    (Array.isArray(report.textChunks) && report.textChunks.length > 0) ||
    hasLeakFlag(report.leakFlags, 'text') ||
    hasLeakFlag(report.leakFlags, 'comment');
  const hasExif =
    Boolean(report.exif && !report.exif.orientationOnly) || hasLeakFlag(report.leakFlags, 'exif');
  const hasOrientationOnly = Boolean(report.exif && report.exif.orientationOnly);
  const hasTrailing = getTrailingByteCount(report.trailingData) > 0 || hasLeakFlag(report.leakFlags, 'trailing-data');

  if (hasGps) tags.push('GPS');
  if (hasThumb) tags.push('THUMB');
  if (hasExif) tags.push('EXIF');
  if (hasXmp) tags.push('XMP');
  if (hasIptc) tags.push('IPTC');
  if (hasText) tags.push('TEXT');
  if (hasTrailing) tags.push('TRAILING');

  if (tags.length === 0 && !report.hasSensitiveMetadata) {
    if (hasOrientationOnly) {
      return { label: 'ORIENTATION (STRIPPED ON EXPORT)', state: 'dirty' };
    }
    return { label: 'CLEAN', state: 'clean' };
  }

  const displayTags = tags.length > 0 ? tags.slice(0, 3).join(' + ') : 'METADATA';
  return {
    label: `${displayTags} (STRIPPED ON EXPORT)`,
    state: 'dirty'
  };
}

/**
 * Extract the first image File/Blob from a DataTransfer (paste or drag-drop).
 * @param {DataTransfer | null | undefined} dataTransfer
 * @returns {File | Blob | null}
 */
export function extractImageFromDataTransfer(dataTransfer) {
  if (!dataTransfer) return null;

  if (dataTransfer.items) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }

  if (dataTransfer.files) {
    for (let i = 0; i < dataTransfer.files.length; i += 1) {
      const file = dataTransfer.files[i];
      if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || '')) {
        return file;
      }
    }
  }

  return null;
}

/**
 * Decode and audit a File/Blob locally without calling fetch() (connect-src 'none' safe).
 * @param {Blob} blob
 */
export async function ingestImageBlob(blob) {
  if (!(blob instanceof Blob)) {
    throw new TypeError('Expected an image Blob or File');
  }

  const arrayBuffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const exifReport = inspect(bytes);
  const exifSummary = formatExifAuditSummary(exifReport);

  let bitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    bitmap = await createImageBitmap(blob);
  }

  return {
    bitmap,
    width: bitmap.width,
    height: bitmap.height,
    byteLength: bytes.byteLength,
    mimeType: blob.type || `image/${exifReport.format}`,
    exifReport,
    exifSummary
  };
}
