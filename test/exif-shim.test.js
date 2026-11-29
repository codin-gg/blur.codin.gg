import test from 'node:test';
import assert from 'node:assert/strict';
import {
  crc32,
  detectFormat,
  inspect,
  inspectAsync,
  scrub,
  verifyClean,
  buildPngChunk
} from '../src/vendor/exif/index.js';

function concat(arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function ascii(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    out[i] = str.charCodeAt(i);
  }
  return out;
}

/**
 * Build a rich little-endian TIFF payload containing Orientation, Make, Software,
 * GPS IFD pointer, ExifIFD pointer, and IFD1 thumbnail.
 */
function buildRichExifTiff({ orientation = 6 } = {}) {
  // Layout:
  // 0..7: TIFF header (8 bytes), IFD0 at 8
  // 8..83: IFD0 (2 + 5*12 + 4 = 66 bytes -> ends at 74), next IFD1 at 112
  // 74..89: Make ASCII "Apple\0" (6B), Software ASCII "blur-test\0" (10B) -> 90
  // 90..107: GPS IFD (2 + 1*12 + 4 = 18B -> ends at 108)
  // 112..141: IFD1 (2 + 2*12 + 4 = 30B -> ends at 142)
  // 142..157: Fake thumbnail bytes (16B)
  const buf = new ArrayBuffer(158);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // Header "II" 42, IFD0 = 8
  bytes[0] = 0x49;
  bytes[1] = 0x49;
  view.setUint16(2, 0x002a, true);
  view.setUint32(4, 8, true);

  // IFD0: 4 entries
  view.setUint16(8, 4, true);
  let e = 10;
  // 1) Make (0x010F), ASCII (2), 6 bytes at offset 74
  view.setUint16(e, 0x010f, true);
  view.setUint16(e + 2, 2, true);
  view.setUint32(e + 4, 6, true);
  view.setUint32(e + 8, 74, true);
  e += 12;

  // 2) Orientation (0x0112), SHORT (3), count 1, value = orientation
  view.setUint16(e, 0x0112, true);
  view.setUint16(e + 2, 3, true);
  view.setUint32(e + 4, 1, true);
  view.setUint16(e + 8, orientation, true);
  e += 12;

  // 3) Software (0x0131), ASCII (2), 10 bytes at offset 80
  view.setUint16(e, 0x0131, true);
  view.setUint16(e + 2, 2, true);
  view.setUint32(e + 4, 10, true);
  view.setUint32(e + 8, 80, true);
  e += 12;

  // 4) GPSInfoIFDPointer (0x8825), LONG (4), count 1, offset 90
  view.setUint16(e, 0x8825, true);
  view.setUint16(e + 2, 4, true);
  view.setUint32(e + 4, 1, true);
  view.setUint32(e + 8, 90, true);
  e += 12;

  // Next IFD = IFD1 at 112
  view.setUint32(e, 112, true);

  bytes.set(ascii('Apple\0'), 74);
  bytes.set(ascii('blur-test\0'), 80);

  // GPS IFD at 90: 1 entry (GPSVersionID 0x0000)
  view.setUint16(90, 1, true);
  view.setUint16(92, 0x0000, true);
  view.setUint16(94, 1, true);
  view.setUint32(96, 4, true);
  bytes.set([2, 3, 0, 0], 100);
  view.setUint32(104, 0, true);

  // IFD1 at 112: 2 entries (JPEGInterchangeFormat 0x0201 & Length 0x0202)
  view.setUint16(112, 2, true);
  view.setUint16(114, 0x0201, true);
  view.setUint16(116, 4, true);
  view.setUint32(118, 1, true);
  view.setUint32(122, 142, true);

  view.setUint16(126, 0x0202, true);
  view.setUint16(128, 4, true);
  view.setUint32(130, 1, true);
  view.setUint32(134, 16, true);
  view.setUint32(138, 0, true);

  bytes.fill(0xaa, 142, 158);
  return bytes;
}

function makeJpegSegment(marker, payload) {
  const len = payload.length + 2;
  const seg = new Uint8Array(2 + len);
  seg[0] = 0xff;
  seg[1] = marker;
  seg[2] = (len >>> 8) & 0xff;
  seg[3] = len & 0xff;
  seg.set(payload, 4);
  return seg;
}

function buildDirtyJpeg() {
  const soi = new Uint8Array([0xff, 0xd8]);
  const jfifPayload = new Uint8Array(14 + 12); // includes 2x2 RGB thumbnail
  jfifPayload.set(ascii('JFIF\0'), 0);
  jfifPayload[5] = 1;
  jfifPayload[6] = 1;
  jfifPayload[12] = 2;
  jfifPayload[13] = 2;
  const app0 = makeJpegSegment(0xe0, jfifPayload);

  const exifApp1 = makeJpegSegment(0xe1, concat([ascii('Exif\0\0'), buildRichExifTiff({ orientation: 6 })]));
  const xmpApp1 = makeJpegSegment(
    0xe1,
    concat([ascii('http://ns.adobe.com/xap/1.0/\0'), ascii('<x:xmpmeta/>')])
  );
  const iccApp2 = makeJpegSegment(0xe2, concat([ascii('ICC_PROFILE\0\x01\x01'), new Uint8Array([1, 2, 3, 4])]));
  const iptcApp13 = makeJpegSegment(0xed, ascii('Photoshop 3.0\x008BIM'));
  const com = makeJpegSegment(0xfe, ascii('secret author note'));
  const dqt = makeJpegSegment(0xdb, new Uint8Array(65));
  const sof0 = makeJpegSegment(0xc0, new Uint8Array([8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
  const sos = makeJpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0]));
  // Scan data including stuffed 0xFF 0x00 and RST0 0xFF 0xD0
  const scan = new Uint8Array([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]);
  const eoi = new Uint8Array([0xff, 0xd9]);
  const trailing = ascii('HIDDEN_TRAILING_SECRET');

  return concat([soi, app0, exifApp1, xmpApp1, iccApp2, iptcApp13, com, dqt, sof0, sos, scan, eoi, trailing]);
}

function buildDirtyPng() {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, 1, false);
  ihdrView.setUint32(4, 1, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const ihdr = buildPngChunk('IHDR', ihdrData);
  const srgb = buildPngChunk('sRGB', new Uint8Array([0]));
  const exif = buildPngChunk('eXIf', buildRichExifTiff({ orientation: 3 }));
  const text = buildPngChunk('tEXt', ascii('Author\0sarah.chen@example.com'));
  const itxtXmp = buildPngChunk('iTXt', ascii('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta/>'));
  const time = buildPngChunk('tIME', new Uint8Array([0x07, 0xea, 12, 1, 10, 30, 0]));
  const idat = buildPngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = buildPngChunk('IEND', new Uint8Array(0));
  const trailing = ascii('PNG_TRAILING_PII');
  return concat([sig, ihdr, srgb, exif, text, itxtXmp, time, idat, iend, trailing]);
}

function makeWebpChunk(fourCC, payload) {
  const pad = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + pad);
  out.set(ascii(fourCC), 0);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function buildDirtyWebp() {
  const vp8xPayload = new Uint8Array(10);
  vp8xPayload[0] = 0x04 | 0x08 | 0x20; // XMP | EXIF | ICCP
  const vp8x = makeWebpChunk('VP8X', vp8xPayload);
  const iccp = makeWebpChunk('ICCP', new Uint8Array([1, 2, 3, 4]));
  const vp8l = makeWebpChunk('VP8L', new Uint8Array([0x2f, 0x00, 0x00, 0x00, 0x00]));
  const exif = makeWebpChunk('EXIF', buildRichExifTiff({ orientation: 8 }));
  const xmp = makeWebpChunk('XMP ', ascii('<x:xmpmeta>secret</x:xmpmeta>'));

  const body = concat([ascii('WEBP'), vp8x, iccp, vp8l, exif, xmp]);
  const riff = new Uint8Array(8);
  riff.set(ascii('RIFF'), 0);
  new DataView(riff.buffer).setUint32(4, body.length, true);
  const trailing = ascii('WEBP_TRAILING');
  return concat([riff, body, trailing]);
}

test('crc32 computes IEEE 802.3 checksum accurately', () => {
  const check = crc32(ascii('123456789'));
  assert.equal(check, 0xcbf43926);
});

test('detectFormat identifies JPEG, PNG, WebP, and unknown payloads', () => {
  assert.equal(detectFormat(buildDirtyJpeg()), 'jpeg');
  assert.equal(detectFormat(buildDirtyPng()), 'png');
  assert.equal(detectFormat(buildDirtyWebp()), 'webp');
  assert.equal(detectFormat(new Uint8Array([0, 1, 2, 3])), 'unknown');
});

test('JPEG inspect, scrub, and verifyClean enforce Frozen v1.0.0 ABI', async () => {
  const dirty = buildDirtyJpeg();
  const report = await inspectAsync(dirty);

  assert.equal(report.format, 'jpeg');
  assert.equal(report.orientation, 6);
  assert.equal(report.hasColorProfile, true);
  assert.equal(report.hasSensitiveMetadata, true);
  assert.ok(report.leakFlags.includes('gps'));
  assert.ok(report.leakFlags.includes('thumbnail'));
  assert.ok(report.leakFlags.includes('xmp'));
  assert.ok(report.leakFlags.includes('iptc'));
  assert.ok(report.leakFlags.includes('comment'));
  assert.ok(report.leakFlags.includes('trailing-data'));
  assert.ok(report.trailingData > 0);

  assert.equal(verifyClean(dirty).clean, false);

  // Scrub preserving orientation + ICC
  const oriented = scrub(dirty, { preserveOrientation: true, preserveColorProfile: true });
  assert.equal(oriented.format, 'jpeg');
  assert.equal(oriented.orientationPreserved, true);
  assert.equal(oriented.colorProfilePreserved, true);
  assert.ok(oriented.removedBytes > 0);
  assert.equal(verifyClean(oriented.data, { allowOrientationOnly: true }).clean, true);
  assert.equal(verifyClean(oriented.data, { allowOrientationOnly: false }).clean, false);

  // Destructive zero-EXIF export gate scrub
  const zeroExif = scrub(dirty, { preserveOrientation: false, preserveColorProfile: true });
  assert.equal(zeroExif.orientationPreserved, false);
  assert.equal(zeroExif.colorProfilePreserved, true);
  const gate = verifyClean(zeroExif.data, { allowOrientationOnly: false });
  assert.equal(gate.clean, true);
  assert.deepEqual(gate.violations, []);
});

test('PNG inspect, scrub, and verifyClean strip eXIf/tEXt/iTXt/tIME and trailing bytes', () => {
  const dirty = buildDirtyPng();
  const report = inspect(dirty);

  assert.equal(report.format, 'png');
  assert.equal(report.orientation, 3);
  assert.equal(report.hasColorProfile, true);
  assert.equal(report.hasSensitiveMetadata, true);
  assert.equal(report.textChunks.length, 2);
  assert.ok(report.xmp);
  assert.ok(report.thumbnail);
  assert.ok(report.trailingData > 0);

  const zeroExif = scrub(dirty, { preserveOrientation: false, preserveColorProfile: true });
  const gate = verifyClean(zeroExif.data, { allowOrientationOnly: false });
  assert.equal(gate.clean, true);
  assert.deepEqual(gate.violations, []);
  assert.equal(inspect(zeroExif.data).hasColorProfile, true);
});

test('WebP inspect, scrub, and verifyClean update VP8X flags and strip EXIF/XMP/trailing bytes', () => {
  const dirty = buildDirtyWebp();
  const report = inspect(dirty);

  assert.equal(report.format, 'webp');
  assert.equal(report.orientation, 8);
  assert.equal(report.hasColorProfile, true);
  assert.equal(report.hasSensitiveMetadata, true);
  assert.ok(report.xmp);
  assert.ok(report.exif);
  assert.ok(report.trailingData > 0);

  const oriented = scrub(dirty, { preserveOrientation: true, preserveColorProfile: true });
  assert.equal(oriented.orientationPreserved, true);
  assert.equal(verifyClean(oriented.data, { allowOrientationOnly: true }).clean, true);
  assert.equal(verifyClean(oriented.data, { allowOrientationOnly: false }).clean, false);

  const zeroExif = scrub(dirty, { preserveOrientation: false, preserveColorProfile: false });
  assert.equal(zeroExif.orientationPreserved, false);
  assert.equal(zeroExif.colorProfilePreserved, false);
  const gate = verifyClean(zeroExif.data, { allowOrientationOnly: false });
  assert.equal(gate.clean, true);
  assert.equal(inspect(zeroExif.data).hasColorProfile, false);
});
