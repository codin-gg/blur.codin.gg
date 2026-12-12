/**
 * Zero-bleed pixel destruction kernels operating directly on native 1:1 ImageData buffers.
 */

export const BLACKOUT_RGB = Object.freeze({ r: 10, g: 10, b: 10, a: 255 }); // #0A0A0A

function clampInt(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Clamp a region box to integer [x0, x1) x [y0, y1) bounds within an image buffer.
 */
export function clampRegionBounds(rect, width, height) {
  const x0 = clampInt(Math.floor(rect.x), 0, width);
  const y0 = clampInt(Math.floor(rect.y), 0, height);
  const x1 = clampInt(Math.ceil(rect.x + rect.w), 0, width);
  const y1 = clampInt(Math.ceil(rect.y + rect.h), 0, height);
  return {
    x0,
    y0,
    x1: Math.max(x0, x1),
    y1: Math.max(y0, y1),
    w: Math.max(0, x1 - x0),
    h: Math.max(0, y1 - y0)
  };
}

/**
 * 1. Solid #0A0A0A Blackout kernel — zeroes all character entropy in [x0, x1) x [y0, y1).
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} imageData
 * @param {{ x: number, y: number, w: number, h: number }} rect
 */
export function applyBlackoutKernel(imageData, rect) {
  const { data, width, height } = imageData;
  const { x0, y0, x1, y1, w, h } = clampRegionBounds(rect, width, height);
  if (w === 0 || h === 0) return;

  for (let y = y0; y < y1; y += 1) {
    let idx = (y * width + x0) * 4;
    for (let x = x0; x < x1; x += 1) {
      data[idx] = BLACKOUT_RGB.r;
      data[idx + 1] = BLACKOUT_RGB.g;
      data[idx + 2] = BLACKOUT_RGB.b;
      data[idx + 3] = BLACKOUT_RGB.a;
      idx += 4;
    }
  }
}

/**
 * Quantize a clamped sub-rectangle into uniform coarse blocks strictly within [x0, x1) x [y0, y1).
 */
export function quantizeSubRectangle(imageData, bounds, blockSize) {
  const { data, width } = imageData;
  const { x0, y0, x1, y1, w, h } = bounds;
  if (w === 0 || h === 0) return;

  const step = Math.max(1, Math.round(blockSize));

  for (let by = y0; by < y1; by += step) {
    const byEnd = Math.min(y1, by + step);
    for (let bx = x0; bx < x1; bx += step) {
      const bxEnd = Math.min(x1, bx + step);
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let count = 0;

      for (let y = by; y < byEnd; y += 1) {
        let idx = (y * width + bx) * 4;
        for (let x = bx; x < bxEnd; x += 1) {
          sumR += data[idx];
          sumG += data[idx + 1];
          sumB += data[idx + 2];
          sumA += data[idx + 3];
          count += 1;
          idx += 4;
        }
      }

      if (count === 0) continue;
      const avgR = Math.round(sumR / count);
      const avgG = Math.round(sumG / count);
      const avgB = Math.round(sumB / count);
      const avgA = Math.round(sumA / count);

      for (let y = by; y < byEnd; y += 1) {
        let idx = (y * width + bx) * 4;
        for (let x = bx; x < bxEnd; x += 1) {
          data[idx] = avgR;
          data[idx + 1] = avgG;
          data[idx + 2] = avgB;
          data[idx + 3] = avgA;
          idx += 4;
        }
      }
    }
  }
}

/**
 * 2. Adaptive coarse Pixelate kernel:
 * blockSize = Math.max(12, Math.round(Math.min(w, h) * 0.22)), strictly clamped to region bounds.
 */
export function applyPixelateKernel(imageData, rect) {
  const bounds = clampRegionBounds(rect, imageData.width, imageData.height);
  if (bounds.w === 0 || bounds.h === 0) return;

  const blockSize = Math.max(12, Math.round(Math.min(bounds.w, bounds.h) * 0.22));
  quantizeSubRectangle(imageData, bounds, blockSize);
}

function boxBlurHorizontalClamped(src, dst, rw, rh, radius) {
  const windowSize = radius * 2 + 1;

  for (let y = 0; y < rh; y += 1) {
    const rowOffset = y * rw * 4;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;

    for (let k = -radius; k <= radius; k += 1) {
      const sx = clampInt(k, 0, rw - 1);
      const sIdx = rowOffset + sx * 4;
      sumR += src[sIdx];
      sumG += src[sIdx + 1];
      sumB += src[sIdx + 2];
      sumA += src[sIdx + 3];
    }

    for (let x = 0; x < rw; x += 1) {
      const dIdx = rowOffset + x * 4;
      dst[dIdx] = Math.round(sumR / windowSize);
      dst[dIdx + 1] = Math.round(sumG / windowSize);
      dst[dIdx + 2] = Math.round(sumB / windowSize);
      dst[dIdx + 3] = Math.round(sumA / windowSize);

      const outX = clampInt(x - radius, 0, rw - 1);
      const inX = clampInt(x + radius + 1, 0, rw - 1);
      const outIdx = rowOffset + outX * 4;
      const inIdx = rowOffset + inX * 4;

      sumR += src[inIdx] - src[outIdx];
      sumG += src[inIdx + 1] - src[outIdx + 1];
      sumB += src[inIdx + 2] - src[outIdx + 2];
      sumA += src[inIdx + 3] - src[outIdx + 3];
    }
  }
}

function boxBlurVerticalClamped(src, dst, rw, rh, radius) {
  const windowSize = radius * 2 + 1;
  const stride = rw * 4;

  for (let x = 0; x < rw; x += 1) {
    const colOffset = x * 4;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;

    for (let k = -radius; k <= radius; k += 1) {
      const sy = clampInt(k, 0, rh - 1);
      const sIdx = sy * stride + colOffset;
      sumR += src[sIdx];
      sumG += src[sIdx + 1];
      sumB += src[sIdx + 2];
      sumA += src[sIdx + 3];
    }

    for (let y = 0; y < rh; y += 1) {
      const dIdx = y * stride + colOffset;
      dst[dIdx] = Math.round(sumR / windowSize);
      dst[dIdx + 1] = Math.round(sumG / windowSize);
      dst[dIdx + 2] = Math.round(sumB / windowSize);
      dst[dIdx + 3] = Math.round(sumA / windowSize);

      const outY = clampInt(y - radius, 0, rh - 1);
      const inY = clampInt(y + radius + 1, 0, rh - 1);
      const outIdx = outY * stride + colOffset;
      const inIdx = inY * stride + colOffset;

      sumR += src[inIdx] - src[outIdx];
      sumG += src[inIdx + 1] - src[outIdx + 1];
      sumB += src[inIdx + 2] - src[outIdx + 2];
      sumA += src[inIdx + 3] - src[outIdx + 3];
    }
  }
}

/**
 * 3. Destructive Zero-Bleed Blur kernel:
 * First quantizes the clamped sub-rectangle at Math.max(8, Math.round(Math.min(w, h) * 0.16))
 * to destroy glyph spatial frequencies, then runs a 3-pass separable box blur (radius >= 10)
 * strictly clamped to [x0, x1) x [y0, y1) so surrounding pixels never bleed in or out.
 */
export function applyDestructiveBlurKernel(imageData, rect) {
  const { data, width, height } = imageData;
  const bounds = clampRegionBounds(rect, width, height);
  const { x0, y0, rw = bounds.w, rh = bounds.h } = bounds;
  if (rw === 0 || rh === 0) return;

  const quantizeBlock = Math.max(8, Math.round(Math.min(rw, rh) * 0.16));
  quantizeSubRectangle(imageData, bounds, quantizeBlock);

  const radius = Math.max(10, Math.round(Math.min(rw, rh) * 0.14));
  const bufA = new Uint8ClampedArray(rw * rh * 4);
  const bufB = new Uint8ClampedArray(rw * rh * 4);

  // Copy quantized sub-rectangle into isolated local buffer
  for (let y = 0; y < rh; y += 1) {
    const srcStart = ((y0 + y) * width + x0) * 4;
    bufA.set(data.subarray(srcStart, srcStart + rw * 4), y * rw * 4);
  }

  for (let pass = 0; pass < 3; pass += 1) {
    boxBlurHorizontalClamped(bufA, bufB, rw, rh, radius);
    boxBlurVerticalClamped(bufB, bufA, rw, rh, radius);
  }

  // Write strictly back into [x0, x1) x [y0, y1)
  for (let y = 0; y < rh; y += 1) {
    const dstStart = ((y0 + y) * width + x0) * 4;
    const rowStart = y * rw * 4;
    data.set(bufA.subarray(rowStart, rowStart + rw * 4), dstStart);
  }
}
