import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPngChunk, inspect, scrub, verifyClean } from '../src/vendor/exif/index.js';
import { injectSyntheticPngMetadata } from '../src/sample.js';
import { formatExifAuditSummary } from '../src/ingest.js';

function buildMinimalCleanPng() {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const view = new DataView(ihdrData.buffer);
  view.setUint32(0, 2, false);
  view.setUint32(4, 2, false);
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

test('synthetic sample metadata injector embeds GPS, thumbnail, and Author text detected on ingest', () => {
  const cleanPng = buildMinimalCleanPng();
  assert.deepEqual(formatExifAuditSummary(inspect(cleanPng)), {
    label: 'CLEAN',
    state: 'clean'
  });

  const samplePng = injectSyntheticPngMetadata(cleanPng);
  const report = inspect(samplePng);
  const summary = formatExifAuditSummary(report);

  assert.equal(summary.state, 'dirty');
  assert.match(summary.label, /GPS/);
  assert.match(summary.label, /THUMB/);
  assert.match(summary.label, /STRIPPED ON EXPORT/);

  const scrubbed = scrub(samplePng, { preserveOrientation: false, preserveColorProfile: true });
  assert.equal(verifyClean(scrubbed.data, { allowOrientationOnly: false }).clean, true);
  assert.deepEqual(formatExifAuditSummary(inspect(scrubbed.data)), {
    label: 'CLEAN',
    state: 'clean'
  });
});
