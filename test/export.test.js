import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPngChunk, inspect, verifyClean } from '../src/vendor/exif/index.js';
import { injectSyntheticPngMetadata } from '../src/sample.js';
import { exportCleanImage } from '../src/export.js';

function buildMinimalPng() {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const view = new DataView(ihdrData.buffer);
  view.setUint32(0, 4, false);
  view.setUint32(4, 4, false);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  const ihdr = buildPngChunk('IHDR', ihdrData);
  const idat = buildPngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = buildPngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let p = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

test('exportCleanImage strips injected EXIF/text metadata and passes strict allowOrientationOnly=false gate', async () => {
  const dirtyPngBytes = injectSyntheticPngMetadata(buildMinimalPng());
  assert.equal(verifyClean(dirtyPngBytes, { allowOrientationOnly: false }).clean, false);

  const mockCanvas = {
    width: 4,
    height: 4,
    toBlob(cb, mimeType) {
      cb(new Blob([dirtyPngBytes], { type: mimeType }));
    }
  };

  const exported = await exportCleanImage({
    flattenedCanvas: mockCanvas,
    requestedMime: 'image/png',
    now: new Date('2026-12-21T19:00:00Z')
  });

  assert.equal(exported.mime, 'image/png');
  assert.equal(exported.extension, 'png');
  assert.equal(exported.webpFallbackUsed, false);
  assert.ok(exported.removedBytes > 0);
  assert.equal(verifyClean(exported.bytes, { allowOrientationOnly: false }).clean, true);
  assert.equal(inspect(exported.bytes).hasSensitiveMetadata, false);
});

test('exportCleanImage detects iOS Safari silent image/webp -> image/png fallback and exports .png cleanly', async () => {
  const pngBytes = buildMinimalPng();
  let requestedType = null;
  let requestedQuality = null;

  const iosSafariCanvas = {
    width: 4,
    height: 4,
    toBlob(cb, mimeType, quality) {
      requestedType = mimeType;
      requestedQuality = quality;
      // Simulate iOS Safari ignoring image/webp and returning an image/png Blob
      cb(new Blob([pngBytes], { type: 'image/png' }));
    }
  };

  const exported = await exportCleanImage({
    flattenedCanvas: iosSafariCanvas,
    requestedMime: 'image/webp'
  });

  assert.equal(requestedType, 'image/webp');
  assert.equal(requestedQuality, 0.9);
  assert.equal(exported.webpFallbackUsed, true);
  assert.equal(exported.mime, 'image/png');
  assert.equal(exported.extension, 'png');
  assert.match(exported.filename, /\.png$/);
  assert.equal(exported.blob.type, 'image/png');
});

test('exportCleanImage hard-fails before returning if post-scrub verifyClean gate reports violations', async () => {
  const pngBytes = buildMinimalPng();
  const mockCanvas = {
    width: 4,
    height: 4,
    convertToBlob: async ({ type }) => new Blob([pngBytes], { type })
  };

  await assert.rejects(
    () =>
      exportCleanImage({
        flattenedCanvas: mockCanvas,
        requestedMime: 'image/png',
        verifyCleanFn: () => ({ clean: false, violations: ['exif-present'] })
      }),
    /Zero-EXIF export gate rejected output \(exif-present\)/
  );
});
