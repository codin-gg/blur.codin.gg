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

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXIF_HEADER = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // "Exif\0\0"
const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_EXT_HEADER = 'http://ns.adobe.com/xmp/extension/\0';
const ICC_HEADER = 'ICC_PROFILE\0';
const JFIF_HEADER = 'JFIF\0';
const JFXX_HEADER = 'JFXX\0';
const ADOBE_HEADER = 'Adobe';

const CAMERA_TAGS = new Set([0x010f, 0x0110, 0xa430, 0xa431, 0xa433, 0xa434]);
const SOFTWARE_TAGS = new Set([0x0131, 0x013d]);
const TIMESTAMP_TAGS = new Set([0x0132, 0x9003, 0x9004, 0x9290, 0x9291, 0x9292]);
const AUTHOR_TAGS = new Set([0x013b, 0x8298, 0x9c9d]);

const PNG_COLOR_CHUNKS = new Set(['iCCP', 'sRGB', 'cICP', 'gAMA', 'cHRM']);
const PNG_STRIP_METADATA_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
const WEBP_CORE_CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF']);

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

function asciiSlice(bytes, start, end) {
  let out = '';
  const limit = Math.min(bytes.length, end);
  for (let i = start; i < limit; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function startsWithAscii(bytes, prefix) {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

function concatBytes(parts) {
  let total = 0;
  for (let i = 0; i < parts.length; i += 1) {
    total += parts[i].length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i += 1) {
    out.set(parts[i], offset);
    offset += parts[i].length;
  }
  return out;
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

  if (bytes.length >= 8) {
    let isPng = true;
    for (let i = 0; i < 8; i += 1) {
      if (bytes[i] !== PNG_SIGNATURE[i]) {
        isPng = false;
        break;
      }
    }
    if (isPng) return 'png';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  return 'unknown';
}

/**
 * Parse a raw TIFF/EXIF payload (with or without leading `Exif\0\0`).
 * @param {Uint8Array} raw
 */
export function parseTiffPayload(raw) {
  let tiff = raw;
  if (startsWithAscii(tiff, 'Exif\0\0')) {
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

  const visitedOffsets = new Set();
  const readIfd = (offset) => {
    if (offset < 8 || offset + 2 > tiff.length || visitedOffsets.has(offset)) {
      return 0;
    }
    visitedOffsets.add(offset);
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
  view.setUint8(0, 0x49);
  view.setUint8(1, 0x49);
  view.setUint16(2, 0x002a, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, 1, true);
  view.setUint16(10, 0x0112, true);
  view.setUint16(12, 3, true);
  view.setUint32(14, 1, true);
  view.setUint16(18, orientation, true);
  view.setUint16(20, 0, true);
  view.setUint32(22, 0, true);
  return new Uint8Array(buf);
}

export function buildPngChunk(type, payload) {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  const checksum = crc32(out.subarray(4, 8 + payload.length));
  view.setUint32(8 + payload.length, checksum, false);
  return out;
}

function buildJpegExifApp1Segment(orientation) {
  const tiff = buildMinimalOrientationTiff(orientation);
  const segLen = 2 + EXIF_HEADER.length + tiff.length;
  const out = new Uint8Array(2 + segLen);
  out[0] = 0xff;
  out[1] = 0xe1;
  out[2] = (segLen >>> 8) & 0xff;
  out[3] = segLen & 0xff;
  out.set(EXIF_HEADER, 4);
  out.set(tiff, 4 + EXIF_HEADER.length);
  return out;
}

function buildWebpChunk(fourCC, payload) {
  const pad = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + pad);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i += 1) {
    out[i] = fourCC.charCodeAt(i);
  }
  view.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function applyExifFindings(parsed, state) {
  if (!parsed) {
    state.leakFlags.add('exif');
    state.hasSensitiveMetadata = true;
    state.exif = {
      present: true,
      byteOrder: 'LE',
      orientation: null,
      orientationOnly: false,
      hasGps: false,
      hasExifIfd: false,
      hasThumbnail: false,
      tagIds: []
    };
    return;
  }

  state.exif = parsed;
  if (parsed.orientation !== null) {
    state.orientation = parsed.orientation;
  }
  if (!parsed.orientationOnly) {
    state.hasSensitiveMetadata = true;
    state.leakFlags.add('exif');
  }
  if (parsed.hasGps) state.leakFlags.add('gps');
  if (parsed.hasCamera) state.leakFlags.add('camera');
  if (parsed.hasSoftware) state.leakFlags.add('software');
  if (parsed.hasTimestamp) state.leakFlags.add('timestamp');
  if (parsed.hasAuthor) state.leakFlags.add('author');
  if (parsed.hasThumbnail) {
    state.leakFlags.add('thumbnail');
    state.thumbnail = {
      present: true,
      offset: parsed.thumbOffset,
      byteLength: parsed.thumbLength
    };
  }
}

function inspectJpeg(bytes, state) {
  state.segments.push({ type: 'SOI', offset: 0, length: 2, sensitive: false });
  let pos = 2;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      state.trailingData = bytes.length - pos;
      break;
    }
    const markerStart = pos;
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= bytes.length) break;
    const marker = bytes[pos];
    pos += 1;

    if (marker === 0xd9) {
      state.segments.push({
        type: 'EOI',
        offset: markerStart,
        length: pos - markerStart,
        sensitive: false
      });
      state.trailingData = bytes.length - pos;
      break;
    }

    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (pos + 2 > bytes.length) break;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    if (segLen < 2 || pos + segLen > bytes.length) break;

    const payload = bytes.subarray(pos + 2, pos + segLen);
    const totalLen = pos + segLen - markerStart;
    pos += segLen;

    if (marker === 0xe0) {
      const isJfxx = startsWithAscii(payload, JFXX_HEADER);
      const hasJfifThumb =
        startsWithAscii(payload, JFIF_HEADER) &&
        payload.length > 14 &&
        payload[12] * payload[13] > 0;
      const sensitive = isJfxx || hasJfifThumb;
      if (sensitive) {
        state.hasSensitiveMetadata = true;
        state.leakFlags.add('thumbnail');
        state.thumbnail = { present: true, offset: markerStart, byteLength: payload.length };
      }
      state.segments.push({ type: 'APP0', offset: markerStart, length: totalLen, sensitive });
    } else if (marker === 0xe1) {
      if (startsWithAscii(payload, 'Exif\0\0')) {
        const parsed = parseTiffPayload(payload);
        applyExifFindings(parsed, state);
        state.segments.push({
          type: 'APP1:EXIF',
          offset: markerStart,
          length: totalLen,
          sensitive: !parsed || !parsed.orientationOnly
        });
      } else if (startsWithAscii(payload, XMP_HEADER) || startsWithAscii(payload, XMP_EXT_HEADER)) {
        state.hasSensitiveMetadata = true;
        state.leakFlags.add('xmp');
        state.xmp = { present: true, byteLength: payload.length };
        state.segments.push({ type: 'APP1:XMP', offset: markerStart, length: totalLen, sensitive: true });
      } else {
        state.hasSensitiveMetadata = true;
        state.leakFlags.add('exif');
        state.segments.push({ type: 'APP1', offset: markerStart, length: totalLen, sensitive: true });
      }
    } else if (marker === 0xe2) {
      if (startsWithAscii(payload, ICC_HEADER)) {
        state.hasColorProfile = true;
        state.segments.push({ type: 'APP2:ICC', offset: markerStart, length: totalLen, sensitive: false });
      } else {
        state.hasSensitiveMetadata = true;
        state.leakFlags.add('vendor-app');
        state.segments.push({ type: 'APP2', offset: markerStart, length: totalLen, sensitive: true });
      }
    } else if (marker === 0xed) {
      state.hasSensitiveMetadata = true;
      state.leakFlags.add('iptc');
      state.segments.push({ type: 'APP13:IPTC', offset: markerStart, length: totalLen, sensitive: true });
    } else if (marker === 0xee) {
      const isAdobe = startsWithAscii(payload, ADOBE_HEADER);
      if (!isAdobe) {
        state.hasSensitiveMetadata = true;
        state.leakFlags.add('vendor-app');
      }
      state.segments.push({ type: 'APP14', offset: markerStart, length: totalLen, sensitive: !isAdobe });
    } else if (marker >= 0xe3 && marker <= 0xef) {
      state.hasSensitiveMetadata = true;
      state.leakFlags.add('vendor-app');
      state.segments.push({
        type: `APP${marker - 0xe0}`,
        offset: markerStart,
        length: totalLen,
        sensitive: true
      });
    } else if (marker === 0xfe) {
      state.hasSensitiveMetadata = true;
      state.leakFlags.add('comment');
      state.textChunks.push({
        type: 'COM',
        keyword: 'Comment',
        byteLength: payload.length
      });
      state.segments.push({ type: 'COM', offset: markerStart, length: totalLen, sensitive: true });
    } else if (marker === 0xda) {
      state.segments.push({ type: 'SOS', offset: markerStart, length: totalLen, sensitive: false });
      // Scan entropy-coded stream until next non-stuffed, non-RST marker
      while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) {
          pos += 1;
          continue;
        }
        let ffEnd = pos + 1;
        while (ffEnd < bytes.length && bytes[ffEnd] === 0xff) {
          ffEnd += 1;
        }
        if (ffEnd >= bytes.length) {
          pos = bytes.length;
          break;
        }
        const nextMarker = bytes[ffEnd];
        if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
          pos = ffEnd + 1;
          continue;
        }
        break;
      }
    } else {
      state.segments.push({
        type: `0xFF${marker.toString(16).toUpperCase().padStart(2, '0')}`,
        offset: markerStart,
        length: totalLen,
        sensitive: false
      });
    }
  }
}

function parsePngTextKeyword(payload) {
  let nul = 0;
  while (nul < payload.length && nul < 80 && payload[nul] !== 0x00) {
    nul += 1;
  }
  return asciiSlice(payload, 0, nul) || 'Text';
}

function inspectPng(bytes, state) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;

  while (pos + 12 <= bytes.length) {
    const chunkStart = pos;
    const len = view.getUint32(pos, false);
    if (pos + 12 + len > bytes.length) {
      break;
    }
    const type = asciiSlice(bytes, pos + 4, pos + 8);
    const payload = bytes.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;

    let sensitive = false;
    if (type === 'eXIf') {
      const parsed = parseTiffPayload(payload);
      applyExifFindings(parsed, state);
      sensitive = !parsed || !parsed.orientationOnly;
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      sensitive = true;
      state.hasSensitiveMetadata = true;
      const keyword = parsePngTextKeyword(payload);
      state.textChunks.push({ type, keyword, byteLength: len });
      state.leakFlags.add('text');
      if (keyword === 'XML:com.adobe.xmp') {
        state.xmp = { present: true, byteLength: len };
        state.leakFlags.add('xmp');
      }
    } else if (type === 'tIME') {
      sensitive = true;
      state.hasSensitiveMetadata = true;
      state.leakFlags.add('timestamp');
    } else if (type === 'iCCP' || type === 'sRGB' || type === 'cICP') {
      state.hasColorProfile = true;
    }

    state.segments.push({
      type,
      offset: chunkStart,
      length: 12 + len,
      sensitive
    });

    if (type === 'IEND') {
      state.trailingData = bytes.length - pos;
      break;
    }
  }
}

function inspectWebp(bytes, state) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  const containerEnd = Math.min(bytes.length, 8 + riffSize);
  if (bytes.length > 8 + riffSize) {
    state.trailingData = bytes.length - (8 + riffSize);
  }

  let pos = 12;
  while (pos + 8 <= containerEnd) {
    const chunkStart = pos;
    const fourCC = asciiSlice(bytes, pos, pos + 4);
    const len = view.getUint32(pos + 4, true);
    const paddedLen = len + (len & 1);
    if (pos + 8 + len > containerEnd) {
      break;
    }
    const payload = bytes.subarray(pos + 8, pos + 8 + len);
    pos += Math.min(containerEnd - chunkStart, 8 + paddedLen);

    let sensitive = false;
    if (fourCC === 'EXIF') {
      const parsed = parseTiffPayload(payload);
      applyExifFindings(parsed, state);
      sensitive = !parsed || !parsed.orientationOnly;
    } else if (fourCC === 'XMP ') {
      sensitive = true;
      state.hasSensitiveMetadata = true;
      state.leakFlags.add('xmp');
      state.xmp = { present: true, byteLength: len };
    } else if (fourCC === 'ICCP') {
      state.hasColorProfile = true;
    } else if (!WEBP_CORE_CHUNKS.has(fourCC)) {
      sensitive = true;
      state.hasSensitiveMetadata = true;
      state.leakFlags.add('vendor-chunk');
    }

    state.segments.push({
      type: fourCC,
      offset: chunkStart,
      length: 8 + len,
      sensitive
    });
  }
}

/**
 * Synchronously inspect binary image bytes for EXIF, XMP, text chunks, thumbnails, and trailing bytes.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input
 */
export function inspect(input) {
  const bytes = toBytes(input);
  const format = detectFormat(bytes);

  const state = {
    format,
    byteLength: bytes.byteLength,
    orientation: null,
    hasColorProfile: false,
    hasSensitiveMetadata: false,
    leakFlags: new Set(),
    segments: [],
    exif: null,
    xmp: null,
    textChunks: [],
    thumbnail: null,
    trailingData: 0
  };

  if (format === 'jpeg') {
    inspectJpeg(bytes, state);
  } else if (format === 'png') {
    inspectPng(bytes, state);
  } else if (format === 'webp') {
    inspectWebp(bytes, state);
  }

  if (state.trailingData > 0) {
    state.hasSensitiveMetadata = true;
    state.leakFlags.add('trailing-data');
  }

  return {
    format: state.format,
    byteLength: state.byteLength,
    orientation: state.orientation,
    hasColorProfile: state.hasColorProfile,
    hasSensitiveMetadata: state.hasSensitiveMetadata,
    leakFlags: Array.from(state.leakFlags),
    segments: state.segments,
    exif: state.exif,
    xmp: state.xmp,
    textChunks: state.textChunks,
    thumbnail: state.thumbnail,
    trailingData: state.trailingData
  };
}

/**
 * Async wrapper around inspect() matching the Frozen v1.0.0 ABI.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input
 */
export async function inspectAsync(input) {
  return inspect(input);
}

function scrubJpeg(bytes, preReport, options) {
  const parts = [new Uint8Array([0xff, 0xd8])];
  const keepOrientation =
    options.preserveOrientation && preReport.orientation !== null && preReport.orientation > 1;
  let insertedOrientation = false;
  let pos = 2;

  const maybeInsertOrientation = () => {
    if (keepOrientation && !insertedOrientation) {
      parts.push(buildJpegExifApp1Segment(preReport.orientation));
      insertedOrientation = true;
    }
  };

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      break;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= bytes.length) break;
    const marker = bytes[pos];
    pos += 1;

    if (marker === 0xd9) {
      maybeInsertOrientation();
      parts.push(new Uint8Array([0xff, 0xd9]));
      break;
    }

    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (pos + 2 > bytes.length) break;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    if (segLen < 2 || pos + segLen > bytes.length) break;
    const payload = bytes.subarray(pos + 2, pos + segLen);
    const canonicalSegment = new Uint8Array(2 + segLen);
    canonicalSegment[0] = 0xff;
    canonicalSegment[1] = marker;
    canonicalSegment.set(bytes.subarray(pos, pos + segLen), 2);
    pos += segLen;

    if (marker === 0xe0) {
      if (startsWithAscii(payload, JFIF_HEADER) && payload.length >= 14) {
        // Keep clean 14-byte JFIF header with thumbnail dimensions zeroed
        const cleanJfif = new Uint8Array(2 + 16);
        cleanJfif[0] = 0xff;
        cleanJfif[1] = 0xe0;
        cleanJfif[2] = 0x00;
        cleanJfif[3] = 0x10;
        cleanJfif.set(payload.subarray(0, 14), 4);
        cleanJfif[16] = 0;
        cleanJfif[17] = 0;
        parts.push(cleanJfif);
        maybeInsertOrientation();
      }
      // Drop JFXX thumbnails and non-JFIF APP0 extensions
    } else if (marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker >= 0xe3 && marker <= 0xef)) {
      if (marker === 0xee && startsWithAscii(payload, ADOBE_HEADER)) {
        maybeInsertOrientation();
        parts.push(canonicalSegment);
      }
      // Strip EXIF, XMP, IPTC, COM, and vendor APPn segments
    } else if (marker === 0xe2) {
      if (options.preserveColorProfile && startsWithAscii(payload, ICC_HEADER)) {
        maybeInsertOrientation();
        parts.push(canonicalSegment);
      }
    } else if (marker === 0xda) {
      maybeInsertOrientation();
      parts.push(canonicalSegment);

      const scanStart = pos;
      let scanEnd = bytes.length;
      let foundEoi = false;

      while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) {
          pos += 1;
          continue;
        }
        const markerPos = pos;
        let ffEnd = pos + 1;
        while (ffEnd < bytes.length && bytes[ffEnd] === 0xff) {
          ffEnd += 1;
        }
        if (ffEnd >= bytes.length) {
          scanEnd = markerPos;
          pos = bytes.length;
          break;
        }
        const nextMarker = bytes[ffEnd];
        if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
          pos = ffEnd + 1;
          continue;
        }
        scanEnd = markerPos;
        if (nextMarker === 0xd9) {
          foundEoi = true;
          pos = ffEnd + 1;
        } else {
          pos = markerPos;
        }
        break;
      }

      parts.push(bytes.subarray(scanStart, scanEnd));
      if (foundEoi) {
        parts.push(new Uint8Array([0xff, 0xd9]));
        break;
      }
    } else {
      maybeInsertOrientation();
      parts.push(canonicalSegment);
    }
  }

  return concatBytes(parts);
}

function scrubPng(bytes, preReport, options) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = [PNG_SIGNATURE];
  const keepOrientation =
    options.preserveOrientation && preReport.orientation !== null && preReport.orientation > 1;
  let insertedOrientation = false;
  let pos = 8;

  while (pos + 12 <= bytes.length) {
    const chunkStart = pos;
    const len = view.getUint32(pos, false);
    if (pos + 12 + len > bytes.length) {
      break;
    }
    const type = asciiSlice(bytes, pos + 4, pos + 8);
    const rawChunk = bytes.subarray(chunkStart, pos + 12 + len);
    pos += 12 + len;

    if (PNG_STRIP_METADATA_CHUNKS.has(type)) {
      continue;
    }
    if (!options.preserveColorProfile && PNG_COLOR_CHUNKS.has(type)) {
      continue;
    }

    parts.push(rawChunk);

    if (type === 'IHDR' && keepOrientation && !insertedOrientation) {
      parts.push(buildPngChunk('eXIf', buildMinimalOrientationTiff(preReport.orientation)));
      insertedOrientation = true;
    }

    if (type === 'IEND') {
      // Truncate any trailing bytes after IEND
      break;
    }
  }

  return concatBytes(parts);
}

function scrubWebp(bytes, preReport, options) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  const containerEnd = Math.min(bytes.length, 8 + riffSize);

  const keepOrientation =
    options.preserveOrientation && preReport.orientation !== null && preReport.orientation > 1;
  const keptChunks = [];
  let vp8xChunkIndex = -1;
  let vp8xPayload = null;
  let hasIccp = false;
  let hasAlpha = false;
  let hasAnim = false;

  let pos = 12;
  while (pos + 8 <= containerEnd) {
    const fourCC = asciiSlice(bytes, pos, pos + 4);
    const len = view.getUint32(pos + 4, true);
    const paddedLen = len + (len & 1);
    if (pos + 8 + len > containerEnd) {
      break;
    }
    const payload = bytes.subarray(pos + 8, pos + 8 + len);
    pos += Math.min(containerEnd - pos, 8 + paddedLen);

    if (fourCC === 'EXIF' || fourCC === 'XMP ') {
      continue;
    }
    if (fourCC === 'ICCP') {
      if (!options.preserveColorProfile) {
        continue;
      }
      hasIccp = true;
      keptChunks.push({ fourCC, payload });
      continue;
    }
    if (!WEBP_CORE_CHUNKS.has(fourCC)) {
      continue;
    }

    if (fourCC === 'VP8X') {
      vp8xChunkIndex = keptChunks.length;
      vp8xPayload = new Uint8Array(payload);
      keptChunks.push({ fourCC, payload: vp8xPayload });
    } else {
      if (fourCC === 'ALPH') hasAlpha = true;
      if (fourCC === 'ANIM') hasAnim = true;
      if (fourCC === 'VP8L' && payload.length >= 5 && ((payload[4] >>> 4) & 1) === 1) {
        hasAlpha = true;
      }
      keptChunks.push({ fourCC, payload });
    }
  }

  let orientationWritten = false;
  if (keepOrientation && vp8xPayload && vp8xPayload.length >= 10) {
    keptChunks.push({
      fourCC: 'EXIF',
      payload: buildMinimalOrientationTiff(preReport.orientation)
    });
    orientationWritten = true;
  }

  if (vp8xPayload && vp8xPayload.length >= 10 && vp8xChunkIndex >= 0) {
    let flags = vp8xPayload[0];
    // Clear XMP (0x04), EXIF (0x08), ICCP (0x20)
    flags &= ~(0x04 | 0x08 | 0x20);
    if (orientationWritten) flags |= 0x08;
    if (hasIccp) flags |= 0x20;
    if (hasAlpha) flags |= 0x10;
    if (hasAnim) flags |= 0x02;
    vp8xPayload[0] = flags;
  }

  const encodedChunks = keptChunks.map((c) => buildWebpChunk(c.fourCC, c.payload));
  let bodyLength = 4; // "WEBP"
  for (let i = 0; i < encodedChunks.length; i += 1) {
    bodyLength += encodedChunks[i].length;
  }

  const header = new Uint8Array(12);
  header[0] = 0x52; // R
  header[1] = 0x49; // I
  header[2] = 0x46; // F
  header[3] = 0x46; // F
  new DataView(header.buffer).setUint32(4, bodyLength, true);
  header[8] = 0x57; // W
  header[9] = 0x45; // E
  header[10] = 0x42; // B
  header[11] = 0x50; // P

  return concatBytes([header, ...encodedChunks]);
}

/**
 * Strip sensitive metadata segments/chunks while optionally preserving display orientation & ICC color profile.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input
 * @param {{ preserveOrientation?: boolean, preserveColorProfile?: boolean }} [options]
 */
export function scrub(input, { preserveOrientation = true, preserveColorProfile = true } = {}) {
  const bytes = toBytes(input);
  const preReport = inspect(bytes);
  const format = preReport.format;

  if (format === 'unknown') {
    throw new Error('Unsupported or unrecognized image container format');
  }

  const options = { preserveOrientation, preserveColorProfile };
  let cleanData;
  if (format === 'jpeg') {
    cleanData = scrubJpeg(bytes, preReport, options);
  } else if (format === 'png') {
    cleanData = scrubPng(bytes, preReport, options);
  } else {
    cleanData = scrubWebp(bytes, preReport, options);
  }

  const postReport = inspect(cleanData);
  const beforeBytes = bytes.byteLength;
  const afterBytes = cleanData.byteLength;

  return {
    data: cleanData,
    format,
    orientationPreserved:
      preserveOrientation &&
      preReport.orientation !== null &&
      postReport.orientation === preReport.orientation,
    colorProfilePreserved: preserveColorProfile && preReport.hasColorProfile && postReport.hasColorProfile,
    beforeBytes,
    afterBytes,
    removedBytes: Math.max(0, beforeBytes - afterBytes),
    report: postReport
  };
}

/**
 * Verify that an image binary contains zero sensitive metadata (and optionally zero orientation EXIF).
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input
 * @param {{ allowOrientationOnly?: boolean }} [options]
 * @returns {{ clean: boolean, violations: string[] }}
 */
export function verifyClean(input, { allowOrientationOnly = true } = {}) {
  const report = inspect(input);
  const violations = [];

  if (report.format === 'unknown') {
    violations.push('unknown-format');
    return { clean: false, violations };
  }

  if (report.exif) {
    if (!allowOrientationOnly) {
      violations.push('exif-present');
    } else if (!report.exif.orientationOnly) {
      violations.push('exif-sensitive-tags');
    }
  }

  if (report.xmp) {
    violations.push('xmp-present');
  }

  if (report.textChunks.length > 0) {
    violations.push('text-chunks-present');
  }

  if (report.thumbnail) {
    violations.push('thumbnail-present');
  }

  if (report.trailingData > 0) {
    violations.push('trailing-data-present');
  }

  if (report.hasSensitiveMetadata && violations.length === 0) {
    violations.push('sensitive-metadata-present');
  }

  return {
    clean: violations.length === 0,
    violations
  };
}
