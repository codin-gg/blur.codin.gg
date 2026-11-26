/**
 * Self-contained @codin-gg/exif v1.0.0 ABI contract shim.
 * Replaced automatically by `npm run sync:exif` when @codin-gg/exif is available.
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Normalize binary input into a Uint8Array view.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input
 * @returns {Uint8Array}
 */
export function toBytes(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected Uint8Array, ArrayBuffer, or ArrayBufferView');
}

/**
 * Compute IEEE 802.3 CRC-32 checksum as an unsigned 32-bit integer.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input
 * @returns {number}
 */
export function crc32(input) {
  const bytes = toBytes(input);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Detect container format from magic header bytes.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input
 * @returns {'jpeg' | 'png' | 'webp' | 'unknown'}
 */
export function detectFormat(input) {
  let bytes;
  try {
    bytes = toBytes(input);
  } catch {
    return 'unknown';
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'webp';
  }

  return 'unknown';
}

const CAMERA_TAGS = new Set([0x010f, 0x0110, 0xa430, 0xa431, 0xa433, 0xa434]);
const SOFTWARE_TAGS = new Set([0x0131, 0x013d]);
const TIMESTAMP_TAGS = new Set([0x0132, 0x9003, 0x9004, 0x9290, 0x9291, 0x9292]);
const AUTHOR_TAGS = new Set([0x013b, 0x8298, 0x9c9d]);

/**
 * Parse a raw TIFF/EXIF payload (with or without leading `Exif\0\0`).
 * @param {Uint8Array} raw
 */
export function parseTiffPayload(raw) {
  let tiff = raw;
  if (
    tiff.length >= 6 &&
    tiff[0] === 0x45 &&
    tiff[1] === 0x78 &&
    tiff[2] === 0x69 &&
    tiff[3] === 0x66 &&
    tiff[4] === 0x00 &&
    tiff[5] === 0x00
  ) {
    tiff = tiff.subarray(6);
  }

  if (tiff.length < 8) {
    return null;
  }

  const littleEndian =
    tiff[0] === 0x49 && tiff[1] === 0x49
      ? true
      : tiff[0] === 0x4d && tiff[1] === 0x4d
        ? false
        : null;
  if (littleEndian === null) {
    return null;
  }

  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (view.getUint16(2, littleEndian) !== 0x002a) {
    return null;
  }

  const ifd0Offset = view.getUint32(4, littleEndian);
  const tagIds = [];
  let orientation = null;
  let exifIfdOffset = 0;
  let gpsIfdOffset = 0;
  let thumbOffset = 0;
  let thumbLength = 0;
  let hasCamera = false;
  let hasSoftware = false;
  let hasTimestamp = false;
  let hasAuthor = false;

  const readIfd = (offset) => {
    if (offset < 8 || offset + 2 > tiff.length) {
      return 0;
    }
    const count = view.getUint16(offset, littleEndian);
    const entriesEnd = offset + 2 + count * 12;
    if (entriesEnd > tiff.length) {
      return 0;
    }
    for (let i = 0; i < count; i += 1) {
      const entryOffset = offset + 2 + i * 12;
      const tag = view.getUint16(entryOffset, littleEndian);
      const type = view.getUint16(entryOffset + 2, littleEndian);
      const valueCount = view.getUint32(entryOffset + 4, littleEndian);
      tagIds.push(tag);

      if (CAMERA_TAGS.has(tag)) hasCamera = true;
      if (SOFTWARE_TAGS.has(tag)) hasSoftware = true;
      if (TIMESTAMP_TAGS.has(tag)) hasTimestamp = true;
      if (AUTHOR_TAGS.has(tag)) hasAuthor = true;

      if (tag === 0x0112 && type === 3 && valueCount >= 1) {
        const val = view.getUint16(entryOffset + 8, littleEndian);
        if (val >= 1 && val <= 8) {
          orientation = val;
        }
      } else if (tag === 0x8769) {
        exifIfdOffset = view.getUint32(entryOffset + 8, littleEndian);
      } else if (tag === 0x8825) {
        gpsIfdOffset = view.getUint32(entryOffset + 8, littleEndian);
      } else if (tag === 0x0201) {
        thumbOffset = view.getUint32(entryOffset + 8, littleEndian);
      } else if (tag === 0x0202) {
        thumbLength = view.getUint32(entryOffset + 8, littleEndian);
      }
    }
    if (entriesEnd + 4 <= tiff.length) {
      return view.getUint32(entriesEnd, littleEndian);
    }
    return 0;
  };

  const ifd1Offset = readIfd(ifd0Offset);
  let hasExifIfd = false;
  let hasGps = false;
  let hasThumbnail = false;

  if (exifIfdOffset >= 8 && exifIfdOffset + 2 <= tiff.length) {
    hasExifIfd = true;
    readIfd(exifIfdOffset);
  }
  if (gpsIfdOffset >= 8 && gpsIfdOffset + 2 <= tiff.length) {
    hasGps = true;
    readIfd(gpsIfdOffset);
  }
  if (ifd1Offset >= 8 && ifd1Offset + 2 <= tiff.length) {
    readIfd(ifd1Offset);
    hasThumbnail = thumbLength > 0 || ifd1Offset > 0;
  }

  const orientationOnly =
    tagIds.length === 1 &&
    tagIds[0] === 0x0112 &&
    !hasExifIfd &&
    !hasGps &&
    !hasThumbnail;

  return {
    present: true,
    byteOrder: littleEndian ? 'LE' : 'BE',
    orientation,
    orientationOnly,
    hasGps,
    hasExifIfd,
    hasThumbnail,
    hasCamera,
    hasSoftware,
    hasTimestamp,
    hasAuthor,
    thumbOffset,
    thumbLength,
    tagIds
  };
}

/**
 * Synthesize a minimal 26-byte TIFF payload containing strictly IFD0 Orientation (0x0112).
 * @param {number} orientation 1..8
 * @returns {Uint8Array}
 */
export function buildMinimalOrientationTiff(orientation) {
  const buf = new ArrayBuffer(26);
  const view = new DataView(buf);
  // Little-endian TIFF header: "II", magic 42, IFD0 offset 8
  view.setUint8(0, 0x49);
  view.setUint8(1, 0x49);
  view.setUint16(2, 0x002a, true);
  view.setUint32(4, 8, true);
  // IFD0 with 1 entry
  view.setUint16(8, 1, true);
  // Entry 0: Tag 0x0112 (Orientation), Type 3 (SHORT), Count 1, Value
  view.setUint16(10, 0x0112, true);
  view.setUint16(12, 3, true);
  view.setUint32(14, 1, true);
  view.setUint16(18, orientation, true);
  view.setUint16(20, 0, true);
  // Next IFD offset = 0
  view.setUint32(22, 0, true);
  return new Uint8Array(buf);
}
