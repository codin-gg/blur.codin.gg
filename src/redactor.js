import { formatBadgeNumber, getRegionHandles } from './state.js';

/**
 * Zero-bleed pixel destruction kernels and 1:1 flattening pipeline.
 */

export const BLACKOUT_RGB = Object.freeze({ r: 10, g: 10, b: 10, a: 255 }); // #0A0A0A
const SPOTLIGHT_DIM_FACTOR = 0.68;

function clampInt(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function createWorkCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  }
  throw new Error('No Canvas implementation available in current environment');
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
 * Quantizes clamped sub-rectangle at Math.max(8, Math.round(Math.min(w, h) * 0.16)),
 * then runs 3-pass separable box blur (radius >= 10) clamped strictly to [x0, x1) x [y0, y1).
 */
export function applyDestructiveBlurKernel(imageData, rect) {
  const { data, width, height } = imageData;
  const bounds = clampRegionBounds(rect, width, height);
  const rw = bounds.w;
  const rh = bounds.h;
  if (rw === 0 || rh === 0) return;

  const quantizeBlock = Math.max(8, Math.round(Math.min(rw, rh) * 0.16));
  quantizeSubRectangle(imageData, bounds, quantizeBlock);

  const radius = Math.max(10, Math.round(Math.min(rw, rh) * 0.14));
  const bufA = new Uint8ClampedArray(rw * rh * 4);
  const bufB = new Uint8ClampedArray(rw * rh * 4);

  for (let y = 0; y < rh; y += 1) {
    const srcStart = ((bounds.y0 + y) * width + bounds.x0) * 4;
    bufA.set(data.subarray(srcStart, srcStart + rw * 4), y * rw * 4);
  }

  for (let pass = 0; pass < 3; pass += 1) {
    boxBlurHorizontalClamped(bufA, bufB, rw, rh, radius);
    boxBlurVerticalClamped(bufB, bufA, rw, rh, radius);
  }

  for (let y = 0; y < rh; y += 1) {
    const dstStart = ((bounds.y0 + y) * width + bounds.x0) * 4;
    const rowStart = y * rw * 4;
    data.set(bufA.subarray(rowStart, rowStart + rw * 4), dstStart);
  }
}

function maskedBlurHorizontal(src, dst, mask, width, height, radius) {
  for (let y = 0; y < height; y += 1) {
    const rowPixOffset = y * width;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    let sumW = 0;

    for (let k = -radius; k <= radius; k += 1) {
      const sx = clampInt(k, 0, width - 1);
      const mIdx = rowPixOffset + sx;
      if (mask[mIdx] === 1) {
        const sIdx = mIdx * 4;
        sumR += src[sIdx];
        sumG += src[sIdx + 1];
        sumB += src[sIdx + 2];
        sumA += src[sIdx + 3];
        sumW += 1;
      }
    }

    for (let x = 0; x < width; x += 1) {
      const mIdx = rowPixOffset + x;
      if (mask[mIdx] === 1 && sumW > 0) {
        const dIdx = mIdx * 4;
        dst[dIdx] = Math.round(sumR / sumW);
        dst[dIdx + 1] = Math.round(sumG / sumW);
        dst[dIdx + 2] = Math.round(sumB / sumW);
        dst[dIdx + 3] = Math.round(sumA / sumW);
      }

      const outX = clampInt(x - radius, 0, width - 1);
      const inX = clampInt(x + radius + 1, 0, width - 1);
      const outM = rowPixOffset + outX;
      const inM = rowPixOffset + inX;

      if (mask[outM] === 1) {
        const outIdx = outM * 4;
        sumR -= src[outIdx];
        sumG -= src[outIdx + 1];
        sumB -= src[outIdx + 2];
        sumA -= src[outIdx + 3];
        sumW -= 1;
      }
      if (mask[inM] === 1) {
        const inIdx = inM * 4;
        sumR += src[inIdx];
        sumG += src[inIdx + 1];
        sumB += src[inIdx + 2];
        sumA += src[inIdx + 3];
        sumW += 1;
      }
    }
  }
}

function maskedBlurVertical(src, dst, mask, width, height, radius) {
  for (let x = 0; x < width; x += 1) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    let sumW = 0;

    for (let k = -radius; k <= radius; k += 1) {
      const sy = clampInt(k, 0, height - 1);
      const mIdx = sy * width + x;
      if (mask[mIdx] === 1) {
        const sIdx = mIdx * 4;
        sumR += src[sIdx];
        sumG += src[sIdx + 1];
        sumB += src[sIdx + 2];
        sumA += src[sIdx + 3];
        sumW += 1;
      }
    }

    for (let y = 0; y < height; y += 1) {
      const mIdx = y * width + x;
      if (mask[mIdx] === 1 && sumW > 0) {
        const dIdx = mIdx * 4;
        dst[dIdx] = Math.round(sumR / sumW);
        dst[dIdx + 1] = Math.round(sumG / sumW);
        dst[dIdx + 2] = Math.round(sumB / sumW);
        dst[dIdx + 3] = Math.round(sumA / sumW);
      }

      const outY = clampInt(y - radius, 0, height - 1);
      const inY = clampInt(y + radius + 1, 0, height - 1);
      const outM = outY * width + x;
      const inM = inY * width + x;

      if (mask[outM] === 1) {
        const outIdx = outM * 4;
        sumR -= src[outIdx];
        sumG -= src[outIdx + 1];
        sumB -= src[outIdx + 2];
        sumA -= src[outIdx + 3];
        sumW -= 1;
      }
      if (mask[inM] === 1) {
        const inIdx = inM * 4;
        sumR += src[inIdx];
        sumG += src[inIdx + 1];
        sumB += src[inIdx + 2];
        sumA += src[inIdx + 3];
        sumW += 1;
      }
    }
  }
}

/**
 * 4. Multi-window Spotlight kernel (runs AFTER inner blackout/pixelate/blur regions are burned in):
 * Keeps the interior union of all spotlight rectangles 100% bit-exact crisp while quantizing,
 * 3-pass blurring, and dimming strictly the exterior pixels with zero cross-boundary bleed.
 */
export function applySpotlightKernel(imageData, spotlightRegions) {
  const { data, width, height } = imageData;
  if (!spotlightRegions || spotlightRegions.length === 0) return;

  const clampedBoxes = spotlightRegions
    .map((r) => clampRegionBounds(r, width, height))
    .filter((b) => b.w > 0 && b.h > 0);
  if (clampedBoxes.length === 0) return;

  const totalPixels = width * height;
  const exteriorMask = new Uint8Array(totalPixels);
  exteriorMask.fill(1);

  for (let i = 0; i < clampedBoxes.length; i += 1) {
    const b = clampedBoxes[i];
    for (let y = b.y0; y < b.y1; y += 1) {
      exteriorMask.fill(0, y * width + b.x0, y * width + b.x1);
    }
  }

  let hasExterior = false;
  for (let i = 0; i < totalPixels; i += 1) {
    if (exteriorMask[i] === 1) {
      hasExterior = true;
      break;
    }
  }
  if (!hasExterior) return;

  const bufA = new Uint8ClampedArray(data);
  const bufB = new Uint8ClampedArray(data.length);

  // Quantize exterior pixels strictly over exteriorMask === 1 to destroy exterior glyph frequencies
  const quantStep = Math.max(8, Math.round(Math.min(width, height) * 0.014));
  for (let by = 0; by < height; by += quantStep) {
    const byEnd = Math.min(height, by + quantStep);
    for (let bx = 0; bx < width; bx += quantStep) {
      const bxEnd = Math.min(width, bx + quantStep);
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let count = 0;

      for (let y = by; y < byEnd; y += 1) {
        for (let x = bx; x < bxEnd; x += 1) {
          const mIdx = y * width + x;
          if (exteriorMask[mIdx] === 1) {
            const idx = mIdx * 4;
            sumR += bufA[idx];
            sumG += bufA[idx + 1];
            sumB += bufA[idx + 2];
            sumA += bufA[idx + 3];
            count += 1;
          }
        }
      }

      if (count === 0) continue;
      const avgR = Math.round(sumR / count);
      const avgG = Math.round(sumG / count);
      const avgB = Math.round(sumB / count);
      const avgA = Math.round(sumA / count);

      for (let y = by; y < byEnd; y += 1) {
        for (let x = bx; x < bxEnd; x += 1) {
          const mIdx = y * width + x;
          if (exteriorMask[mIdx] === 1) {
            const idx = mIdx * 4;
            bufA[idx] = avgR;
            bufA[idx + 1] = avgG;
            bufA[idx + 2] = avgB;
            bufA[idx + 3] = avgA;
          }
        }
      }
    }
  }

  const radius = Math.max(12, Math.round(Math.min(width, height) * 0.02));
  for (let pass = 0; pass < 3; pass += 1) {
    maskedBlurHorizontal(bufA, bufB, exteriorMask, width, height, radius);
    maskedBlurVertical(bufB, bufA, exteriorMask, width, height, radius);
  }

  for (let p = 0; p < totalPixels; p += 1) {
    if (exteriorMask[p] === 1) {
      const idx = p * 4;
      data[idx] = Math.round(bufA[idx] * SPOTLIGHT_DIM_FACTOR);
      data[idx + 1] = Math.round(bufA[idx + 1] * SPOTLIGHT_DIM_FACTOR);
      data[idx + 2] = Math.round(bufA[idx + 2] * SPOTLIGHT_DIM_FACTOR);
      data[idx + 3] = bufA[idx + 3];
    }
  }
}

/**
 * Execute the strict Zero-Bleed Pixel Flattening Order on an ImageData buffer:
 * 1) blackout (#0A0A0A) -> 2) pixelate -> 3) quantized 3-pass clamped blur -> 4) spotlight surround.
 */
export function flattenPixelRedactions(imageData, regions) {
  const blackouts = [];
  const pixelates = [];
  const blurs = [];
  const spotlights = [];

  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i];
    if (r.kind === 'blackout') blackouts.push(r);
    else if (r.kind === 'pixelate') pixelates.push(r);
    else if (r.kind === 'blur') blurs.push(r);
    else if (r.kind === 'spotlight') spotlights.push(r);
  }

  for (let i = 0; i < blackouts.length; i += 1) {
    applyBlackoutKernel(imageData, blackouts[i]);
  }
  for (let i = 0; i < pixelates.length; i += 1) {
    applyPixelateKernel(imageData, pixelates[i]);
  }
  for (let i = 0; i < blurs.length; i += 1) {
    applyDestructiveBlurKernel(imageData, blurs[i]);
  }
  if (spotlights.length > 0) {
    applySpotlightKernel(imageData, spotlights);
  }

  return imageData;
}

function paintArrowCallout(ctx, arrow, refDim) {
  const x1 = arrow.x;
  const y1 = arrow.y;
  const x2 = arrow.x2;
  const y2 = arrow.y2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length < 2) return;

  const angle = Math.atan2(dy, dx);
  const shaftWidth = clampInt(Math.round(refDim * 0.0055), 3, 9);
  const headLen = Math.min(length * 0.65, Math.max(14, shaftWidth * 4.4));
  const headSpread = Math.PI / 6.2;

  const shaftEndX = x2 - Math.cos(angle) * (headLen * 0.68);
  const shaftEndY = y2 - Math.sin(angle) * (headLen * 0.68);

  const leftX = x2 - headLen * Math.cos(angle - headSpread);
  const leftY = y2 - headLen * Math.sin(angle - headSpread);
  const rightX = x2 - headLen * Math.cos(angle + headSpread);
  const rightY = y2 - headLen * Math.sin(angle + headSpread);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Contrast halo
  ctx.strokeStyle = 'rgba(13, 15, 17, 0.85)';
  ctx.lineWidth = shaftWidth + 3;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(leftX, leftY);
  ctx.lineTo(rightX, rightY);
  ctx.closePath();
  ctx.lineWidth = 3;
  ctx.stroke();

  // Crimson vector shaft + arrowhead
  ctx.strokeStyle = '#F85149';
  ctx.fillStyle = '#F85149';
  ctx.lineWidth = shaftWidth;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(leftX, leftY);
  ctx.lineTo(rightX, rightY);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

function paintBadgeCallout(ctx, badge) {
  const cx = badge.x + badge.w * 0.5;
  const cy = badge.y + badge.h * 0.5;
  const radius = Math.max(12, Math.min(badge.w, badge.h) * 0.5);
  const label = formatBadgeNumber(badge.stepNumber);

  ctx.save();

  // Dark outer ring for contrast on white cards
  ctx.fillStyle = '#0D0F11';
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 1.5, 0, Math.PI * 2);
  ctx.fill();

  // Crimson badge body
  ctx.fillStyle = '#F85149';
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  // Crisp inner hairline
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = Math.max(1.5, radius * 0.09);
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(4, radius - ctx.lineWidth * 0.5), 0, Math.PI * 2);
  ctx.stroke();

  // Tabular monospace step label
  const fontSize = Math.max(11, Math.round(radius * 0.92));
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, cy + 0.5);

  ctx.restore();
}

/**
 * 5. Composite arrow and numbered badge ("01", "02", ...) callouts onto a 2D canvas context.
 */
export function paintCallouts(ctx, regions, width, height) {
  const refDim = Math.min(width, height);
  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i];
    if (r.kind === 'arrow') {
      paintArrowCallout(ctx, r, refDim);
    } else if (r.kind === 'badge') {
      paintBadgeCallout(ctx, r);
    }
  }
}

/**
 * Render an irreversible single-layer 1:1 native-resolution flattened canvas for export or preview.
 */
export function renderFlattenedCanvas(sourceBitmap, regions, existingSourcePixels = null) {
  const width = sourceBitmap.width;
  const height = sourceBitmap.height;
  const outCanvas = createWorkCanvas(width, height);
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true });

  let imageData;
  if (existingSourcePixels && existingSourcePixels.length === width * height * 4) {
    imageData = ctx.createImageData(width, height);
    imageData.data.set(existingSourcePixels);
  } else {
    ctx.drawImage(sourceBitmap, 0, 0);
    imageData = ctx.getImageData(0, 0, width, height);
  }

  flattenPixelRedactions(imageData, regions);
  ctx.putImageData(imageData, 0, 0);
  paintCallouts(ctx, regions, width, height);

  return outCanvas;
}

/**
 * Extract and cache raw 1:1 RGBA source pixels once on ingest for fast live redaction re-flattening.
 */
export function extractSourcePixels(sourceBitmap) {
  const work = createWorkCanvas(sourceBitmap.width, sourceBitmap.height);
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceBitmap, 0, 0);
  return new Uint8ClampedArray(ctx.getImageData(0, 0, sourceBitmap.width, sourceBitmap.height).data);
}

/**
 * Render the interactive HiDPI canvas viewport including zoom/pan, spotlight guides,
 * selection frame, and 8-handle screen-space resize grips (zero inline DOM styles).
 */
export function renderInteractiveViewport({
  canvas,
  flattenedCanvas,
  viewport,
  regions,
  selectedId,
  draftRegion
}) {
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);
  ctx.clearRect(0, 0, viewport.cssWidth, viewport.cssHeight);

  if (!flattenedCanvas) {
    ctx.restore();
    return;
  }

  const imgW = flattenedCanvas.width;
  const imgH = flattenedCanvas.height;
  const drawW = imgW * viewport.zoom;
  const drawH = imgH * viewport.zoom;

  ctx.imageSmoothingEnabled = viewport.zoom < 1.75;
  if (ctx.imageSmoothingEnabled) {
    ctx.imageSmoothingQuality = 'high';
  }

  // Subtle shadow + crisp 1px border around canvas sheet
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fillRect(viewport.panX + 2, viewport.panY + 4, drawW, drawH);

  ctx.drawImage(flattenedCanvas, viewport.panX, viewport.panY, drawW, drawH);

  ctx.strokeStyle = '#262B30';
  ctx.lineWidth = 1;
  ctx.strokeRect(viewport.panX - 0.5, viewport.panY - 0.5, drawW + 1, drawH + 1);

  // Subtle non-exported guide outline for spotlight windows so edges stay discoverable
  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i];
    if (r.kind === 'spotlight' && r.id !== selectedId) {
      const sx = viewport.panX + r.x * viewport.zoom;
      const sy = viewport.panY + r.y * viewport.zoom;
      const sw = r.w * viewport.zoom;
      const sh = r.h * viewport.zoom;
      ctx.save();
      ctx.strokeStyle = 'rgba(236, 239, 244, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(sx + 0.5, sy + 0.5, sw, sh);
      ctx.restore();
    }
  }

  // Active draft outline during pointer creation
  if (draftRegion && draftRegion.kind !== 'arrow') {
    const dx = viewport.panX + draftRegion.x * viewport.zoom;
    const dy = viewport.panY + draftRegion.y * viewport.zoom;
    const dw = draftRegion.w * viewport.zoom;
    const dh = draftRegion.h * viewport.zoom;
    ctx.save();
    ctx.strokeStyle = '#ECEFF4';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(dx, dy, dw, dh);
    ctx.restore();
  }

  // Selected region frame + 8 resize handles (or 2 arrow endpoint grips)
  if (selectedId) {
    const selected = regions.find((r) => r.id === selectedId);
    if (selected) {
      ctx.save();
      const accent = selected.kind === 'arrow' || selected.kind === 'badge' ? '#F85149' : '#ECEFF4';

      if (selected.kind !== 'arrow') {
        const sx = viewport.panX + selected.x * viewport.zoom;
        const sy = viewport.panY + selected.y * viewport.zoom;
        const sw = selected.w * viewport.zoom;
        const sh = selected.h * viewport.zoom;

        ctx.strokeStyle = '#0D0F11';
        ctx.lineWidth = 3;
        ctx.strokeRect(sx, sy, sw, sh);

        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx, sy, sw, sh);
      }

      const handles = getRegionHandles(selected);
      const handleSize = 8;
      const half = handleSize * 0.5;

      for (let i = 0; i < handles.length; i += 1) {
        const h = handles[i];
        const hx = viewport.panX + h.x * viewport.zoom;
        const hy = viewport.panY + h.y * viewport.zoom;

        ctx.fillStyle = '#ECEFF4';
        ctx.strokeStyle = '#0D0F11';
        ctx.lineWidth = 1.5;

        if (selected.kind === 'arrow') {
          ctx.beginPath();
          ctx.arc(hx, hy, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillRect(hx - half, hy - half, handleSize, handleSize);
          ctx.strokeRect(hx - half, hy - half, handleSize, handleSize);
        }
      }

      ctx.restore();
    }
  }

  ctx.restore();
}
