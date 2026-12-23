import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLACKOUT_RGB,
  applyBlackoutKernel,
  applyPixelateKernel,
  applyDestructiveBlurKernel,
  flattenPixelRedactions
} from '../src/redactor.js';

function createBuffer(width, height, fillRgba = [24, 28, 32, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 4;
    data[idx] = fillRgba[0];
    data[idx + 1] = fillRgba[1];
    data[idx + 2] = fillRgba[2];
    data[idx + 3] = fillRgba[3];
  }
  return { data, width, height };
}

function getPixel(img, x, y) {
  const idx = (y * img.width + x) * 4;
  return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]];
}

function setPixel(img, x, y, rgba) {
  const idx = (y * img.width + x) * 4;
  img.data[idx] = rgba[0];
  img.data[idx + 1] = rgba[1];
  img.data[idx + 2] = rgba[2];
  img.data[idx + 3] = rgba[3];
}

function paintCanaryGlyphPattern(img, x0, y0, w, h) {
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      // High-frequency 2px alternating vertical/horizontal glyph strokes (0 vs 255)
      const bright = ((x >> 1) + (y >> 1)) % 2 === 0;
      setPixel(img, x, y, bright ? [255, 255, 255, 255] : [0, 0, 0, 255]);
    }
  }
}

test('blackout kernel destroys 100% of canary contrast (#0A0A0A) with zero exterior modification', () => {
  const img = createBuffer(120, 80, [40, 50, 60, 255]);
  const rect = { x: 20, y: 15, w: 60, h: 30 };
  paintCanaryGlyphPattern(img, rect.x, rect.y, rect.w, rect.h);

  // Place bright canary 1px outside top-left border
  setPixel(img, 19, 15, [255, 0, 128, 255]);

  applyBlackoutKernel(img, rect);

  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      assert.deepEqual(getPixel(img, x, y), [
        BLACKOUT_RGB.r,
        BLACKOUT_RGB.g,
        BLACKOUT_RGB.b,
        BLACKOUT_RGB.a
      ]);
    }
  }

  // Exterior canary 1px away is completely untouched
  assert.deepEqual(getPixel(img, 19, 15), [255, 0, 128, 255]);
});

test('pixelate kernel enforces adaptive >=12px coarse blocks with zero sub-block contrast or edge bleed', () => {
  const img = createBuffer(160, 120, [18, 22, 26, 255]);
  const rect = { x: 30, y: 25, w: 80, h: 48 };
  paintCanaryGlyphPattern(img, rect.x, rect.y, rect.w, rect.h);

  // Place magenta canary ring immediately 1px outside region perimeter
  for (let x = rect.x - 1; x <= rect.x + rect.w; x += 1) {
    setPixel(img, x, rect.y - 1, [255, 0, 255, 255]);
    setPixel(img, x, rect.y + rect.h, [255, 0, 255, 255]);
  }

  applyPixelateKernel(img, rect);

  const expectedBlock = Math.max(12, Math.round(Math.min(rect.w, rect.h) * 0.22));
  assert.ok(expectedBlock >= 12);

  // Every pixel within the first coarse block must have zero internal contrast variance
  const anchor = getPixel(img, rect.x, rect.y);
  for (let dy = 0; dy < expectedBlock; dy += 1) {
    for (let dx = 0; dx < expectedBlock; dx += 1) {
      assert.deepEqual(getPixel(img, rect.x + dx, rect.y + dy), anchor);
    }
  }
  // Zero green-channel contamination from exterior magenta [255, 0, 255] ring (grayscale glyph pattern requires R===G===B)
  assert.equal(anchor[0], anchor[1]);
  assert.equal(anchor[1], anchor[2]);

  // Exterior 1px border ring untouched
  assert.deepEqual(getPixel(img, rect.x, rect.y - 1), [255, 0, 255, 255]);
  assert.deepEqual(getPixel(img, rect.x, rect.y + rect.h), [255, 0, 255, 255]);
});

test('destructive blur kernel destroys canary glyph frequencies and clamps strictly to region boundaries', () => {
  const img = createBuffer(180, 120, [30, 30, 30, 255]);
  const rect = { x: 40, y: 30, w: 96, h: 44 };
  paintCanaryGlyphPattern(img, rect.x, rect.y, rect.w, rect.h);

  // Place neon green canary border 1px outside the blur box
  for (let y = rect.y - 1; y <= rect.y + rect.h; y += 1) {
    setPixel(img, rect.x - 1, y, [0, 255, 0, 255]);
    setPixel(img, rect.x + rect.w, y, [0, 255, 0, 255]);
  }
  for (let x = rect.x - 1; x <= rect.x + rect.w; x += 1) {
    setPixel(img, x, rect.y - 1, [0, 255, 0, 255]);
    setPixel(img, x, rect.y + rect.h, [0, 255, 0, 255]);
  }

  const snapshotBefore = new Uint8ClampedArray(img.data);
  applyDestructiveBlurKernel(img, rect);

  // 1. Zero outward bleed: every single pixel outside [40, 136) x [30, 74) must be bit-exact unchanged
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const inside = x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
      if (!inside) {
        const idx = (y * img.width + x) * 4;
        assert.equal(img.data[idx], snapshotBefore[idx]);
        assert.equal(img.data[idx + 1], snapshotBefore[idx + 1]);
        assert.equal(img.data[idx + 2], snapshotBefore[idx + 2]);
      }
    }
  }

  // 2. Zero inward bleed from exterior neon green [0, 255, 0]: interior grayscale pixels keep R === G === B
  // and high-frequency 255 adjacent contrast is completely collapsed
  let maxAdjacentDelta = 0;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const [r, g, b] = getPixel(img, x, y);
      assert.equal(r, g, 'exterior green channel must never bleed inward');
      assert.equal(g, b);
      if (x + 1 < rect.x + rect.w) {
        const [nr] = getPixel(img, x + 1, y);
        maxAdjacentDelta = Math.max(maxAdjacentDelta, Math.abs(nr - r));
      }
    }
  }
  assert.ok(maxAdjacentDelta <= 8, `expected collapsed glyph contrast, got delta=${maxAdjacentDelta}`);
});

test('flattening order zeroes blackout characters before blur or spotlight runs and enforces zero spotlight boundary bleed', () => {
  // Uniform neutral dark gray background [48, 48, 48, 255]
  const img = createBuffer(200, 140, [48, 48, 48, 255]);

  const spotlightA = { kind: 'spotlight', x: 30, y: 25, w: 60, h: 60 };
  const spotlightB = { kind: 'spotlight', x: 120, y: 40, w: 50, h: 50 };

  // Place crisp bright white canary right INSIDE spotlightA's left/top boundary (30, 25)
  setPixel(img, 30, 25, [255, 255, 255, 255]);
  setPixel(img, 31, 25, [12, 240, 180, 255]);

  // Place bright white secret OUTSIDE spotlightA at (100, 30), covered by a blackout region!
  for (let y = 28; y < 38; y += 1) {
    for (let x = 96; x < 112; x += 1) {
      setPixel(img, x, y, [255, 255, 255, 255]);
    }
  }
  const blackoutOverSecret = { kind: 'blackout', x: 96, y: 28, w: 16, h: 10 };

  const expectedInteriorCopy = new Uint8ClampedArray(img.data);

  flattenPixelRedactions(img, [spotlightA, spotlightB, blackoutOverSecret]);

  // 1. Zero inward bleed: every pixel inside spotlightA and spotlightB is 100% bit-exact crisp
  for (const spot of [spotlightA, spotlightB]) {
    for (let y = spot.y; y < spot.y + spot.h; y += 1) {
      for (let x = spot.x; x < spot.x + spot.w; x += 1) {
        const idx = (y * img.width + x) * 4;
        assert.equal(img.data[idx], expectedInteriorCopy[idx]);
        assert.equal(img.data[idx + 1], expectedInteriorCopy[idx + 1]);
        assert.equal(img.data[idx + 2], expectedInteriorCopy[idx + 2]);
      }
    }
  }

  // 2. Zero outward bleed from spotlightA's bright [255, 255, 255] / [12, 240, 180] inner edge pixels
  // into adjacent exterior pixel (29, 25): since all exterior non-blackout pixels were [48, 48, 48],
  // (29, 25) must NEVER exceed dimmed 48 (Math.round(48 * 0.68) = 33)!
  const [extR, extG, extB] = getPixel(img, 29, 25);
  assert.equal(extR, 33);
  assert.equal(extG, 33);
  assert.equal(extB, 33);

  // 3. Blackout secret burned BEFORE spotlight blur: no pixel near (96..112, 28..38) can exceed dimmed 48 (33),
  // proving the [255, 255, 255] secret underneath blackout was zeroed to #0A0A0A prior to spotlight convolution!
  for (let y = 20; y < 46; y += 1) {
    for (let x = 90; x < 118; x += 1) {
      const [r, g, b] = getPixel(img, x, y);
      assert.ok(r <= 33 && g <= 33 && b <= 33, `secret brightness leaked at (${x},${y}): ${r},${g},${b}`);
    }
  }
});
