export const MAX_UNDO_STEPS = 100;

export const RECT_KINDS = new Set(['blackout', 'pixelate', 'blur', 'spotlight']);
export const ALL_TOOLS = ['blackout', 'pixelate', 'blur', 'spotlight', 'arrow', 'badge'];
export const HANDLE_NAMES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export const DESKTOP_HIT_SLOP_PX = 10;
export const TOUCH_HIT_SLOP_PX = 28; // >= 24px required on mobile touch

function cloneRegion(region) {
  return Object.freeze({ ...region });
}

function freezeRegions(regions) {
  return Object.freeze(regions.map(cloneRegion));
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Create a fresh immutable 100-step history state.
 * @param {{ imageWidth?: number, imageHeight?: number }} [bounds]
 */
export function createEditorState({ imageWidth = 0, imageHeight = 0 } = {}) {
  return Object.freeze({
    imageWidth,
    imageHeight,
    regions: freezeRegions([]),
    past: Object.freeze([]),
    future: Object.freeze([]),
    selectedId: null,
    activeTool: 'blackout',
    nextSeq: 1
  });
}

/**
 * Format a badge step integer as two-digit tabular string ("01", "02", ...).
 * @param {number} stepNumber
 * @returns {string}
 */
export function formatBadgeNumber(stepNumber) {
  const n = Math.max(1, Math.round(Number(stepNumber) || 1));
  return String(n).padStart(2, '0');
}

/**
 * Compute the next auto-incrementing badge step number from existing regions.
 * @param {readonly object[]} regions
 * @returns {number}
 */
export function getNextBadgeStepNumber(regions) {
  let maxStep = 0;
  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i];
    if (r.kind === 'badge' && typeof r.stepNumber === 'number' && r.stepNumber > maxStep) {
      maxStep = r.stepNumber;
    }
  }
  return maxStep + 1;
}

/**
 * Normalize and clamp a region to native source-image pixel bounds.
 */
export function normalizeRegion(raw, imageWidth, imageHeight) {
  if (raw.kind === 'arrow') {
    const x1 = clamp(Math.round(raw.x), 0, imageWidth);
    const y1 = clamp(Math.round(raw.y), 0, imageHeight);
    const rawX2 = typeof raw.x2 === 'number' ? raw.x2 : raw.x + (raw.w || 0);
    const rawY2 = typeof raw.y2 === 'number' ? raw.y2 : raw.y + (raw.h || 0);
    const x2 = clamp(Math.round(rawX2), 0, imageWidth);
    const y2 = clamp(Math.round(rawY2), 0, imageHeight);
    return cloneRegion({
      id: raw.id,
      kind: 'arrow',
      x: x1,
      y: y1,
      w: x2 - x1,
      h: y2 - y1,
      x2,
      y2
    });
  }

  let rx = raw.x;
  let ry = raw.y;
  let rw = raw.w;
  let rh = raw.h;

  if (rw < 0) {
    rx += rw;
    rw = -rw;
  }
  if (rh < 0) {
    ry += rh;
    rh = -rh;
  }

  const x0 = clamp(Math.round(rx), 0, imageWidth);
  const y0 = clamp(Math.round(ry), 0, imageHeight);
  const x1 = clamp(Math.round(rx + rw), 0, imageWidth);
  const y1 = clamp(Math.round(ry + rh), 0, imageHeight);

  const normalized = {
    id: raw.id,
    kind: raw.kind,
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0)
  };

  if (raw.kind === 'badge') {
    normalized.stepNumber = raw.stepNumber || 1;
  }

  return cloneRegion(normalized);
}

/**
 * Commit a new regions array onto the immutable 100-step undo stack.
 */
export function commitRegions(state, nextRegions, selectedId = state.selectedId) {
  const frozenNext = freezeRegions(nextRegions);
  const nextPast = [...state.past, state.regions];
  if (nextPast.length > MAX_UNDO_STEPS) {
    nextPast.splice(0, nextPast.length - MAX_UNDO_STEPS);
  }

  return Object.freeze({
    ...state,
    regions: frozenNext,
    past: Object.freeze(nextPast),
    future: Object.freeze([]),
    selectedId
  });
}

export function addRegion(state, draftRegion) {
  const id = draftRegion.id || `r_${state.nextSeq}`;
  const withDefaults = { ...draftRegion, id };
  if (withDefaults.kind === 'badge' && typeof withDefaults.stepNumber !== 'number') {
    withDefaults.stepNumber = getNextBadgeStepNumber(state.regions);
  }
  const region = normalizeRegion(withDefaults, state.imageWidth, state.imageHeight);
  const committed = commitRegions(state, [...state.regions, region], region.id);
  return Object.freeze({
    ...committed,
    nextSeq: state.nextSeq + 1
  });
}

export function updateRegion(state, id, patch, { recordHistory = true } = {}) {
  let found = false;
  const updated = state.regions.map((r) => {
    if (r.id !== id) return r;
    found = true;
    return normalizeRegion({ ...r, ...patch, id: r.id }, state.imageWidth, state.imageHeight);
  });

  if (!found) return state;

  if (!recordHistory) {
    return Object.freeze({
      ...state,
      regions: freezeRegions(updated)
    });
  }

  return commitRegions(state, updated, state.selectedId);
}

export function selectRegion(state, selectedId) {
  if (state.selectedId === selectedId) return state;
  return Object.freeze({
    ...state,
    selectedId
  });
}

export function setActiveTool(state, tool, { clearSelection = false } = {}) {
  if (!ALL_TOOLS.includes(tool)) return state;
  return Object.freeze({
    ...state,
    activeTool: tool,
    selectedId: clearSelection ? null : state.selectedId
  });
}

/**
 * Switch a selected rectangular region between 'blackout' | 'pixelate' | 'blur' | 'spotlight'.
 */
export function switchSelectedRegionKind(state, nextKind) {
  if (!RECT_KINDS.has(nextKind)) {
    return setActiveTool(state, nextKind, { clearSelection: true });
  }

  if (!state.selectedId) {
    return setActiveTool(state, nextKind);
  }

  const target = state.regions.find((r) => r.id === state.selectedId);
  if (!target || !RECT_KINDS.has(target.kind)) {
    return setActiveTool(state, nextKind, { clearSelection: true });
  }

  if (target.kind === nextKind) {
    return setActiveTool(state, nextKind);
  }

  const nextRegions = state.regions.map((r) =>
    r.id === target.id ? cloneRegion({ ...r, kind: nextKind }) : r
  );
  const committed = commitRegions(state, nextRegions, target.id);
  return Object.freeze({
    ...committed,
    activeTool: nextKind
  });
}

export function deleteSelectedRegion(state) {
  if (!state.selectedId) return state;
  const nextRegions = state.regions.filter((r) => r.id !== state.selectedId);
  if (nextRegions.length === state.regions.length) return state;
  return commitRegions(state, nextRegions, null);
}

export function undo(state) {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  const nextPast = state.past.slice(0, -1);
  const nextFuture = [state.regions, ...state.future].slice(0, MAX_UNDO_STEPS);
  const stillExists =
    state.selectedId && previous.some((r) => r.id === state.selectedId) ? state.selectedId : null;

  return Object.freeze({
    ...state,
    regions: previous,
    past: Object.freeze(nextPast),
    future: Object.freeze(nextFuture),
    selectedId: stillExists
  });
}

export function redo(state) {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  const nextFuture = state.future.slice(1);
  const nextPast = [...state.past, state.regions].slice(-MAX_UNDO_STEPS);
  const stillExists =
    state.selectedId && next.some((r) => r.id === state.selectedId) ? state.selectedId : null;

  return Object.freeze({
    ...state,
    regions: next,
    past: Object.freeze(nextPast),
    future: Object.freeze(nextFuture),
    selectedId: stillExists
  });
}

/**
 * Return handle positions in native source-image coordinates for a region.
 * Rectangles/badges expose 8 handles; arrows expose 'start' and 'end'.
 */
export function getRegionHandles(region) {
  if (region.kind === 'arrow') {
    return [
      { name: 'start', x: region.x, y: region.y },
      { name: 'end', x: region.x2, y: region.y2 }
    ];
  }

  const { x, y, w, h } = region;
  const mx = x + w / 2;
  const my = y + h / 2;
  const r = x + w;
  const b = y + h;

  return [
    { name: 'nw', x, y },
    { name: 'n', x: mx, y },
    { name: 'ne', x: r, y },
    { name: 'e', x: r, y: my },
    { name: 'se', x: r, y: b },
    { name: 's', x: mx, y: b },
    { name: 'sw', x, y: b },
    { name: 'w', x, y: my }
  ];
}

/**
 * Hit-test handles of a selected region using zoom-compensated hit-slop (>= 24px on touch).
 * @param {object} region
 * @param {number} imgX
 * @param {number} imgY
 * @param {{ zoom?: number, isTouch?: boolean, hitSlopScreenPx?: number }} [opts]
 * @returns {string | null}
 */
export function hitTestRegionHandles(
  region,
  imgX,
  imgY,
  { zoom = 1, isTouch = false, hitSlopScreenPx } = {}
) {
  if (!region) return null;
  const screenSlop =
    typeof hitSlopScreenPx === 'number'
      ? hitSlopScreenPx
      : isTouch
        ? TOUCH_HIT_SLOP_PX
        : DESKTOP_HIT_SLOP_PX;
  const radiusImg = screenSlop / Math.max(zoom, 0.05);
  const handles = getRegionHandles(region);

  let bestName = null;
  let bestDistSq = radiusImg * radiusImg;

  for (let i = 0; i < handles.length; i += 1) {
    const h = handles[i];
    const dx = imgX - h.x;
    const dy = imgY - h.y;
    const distSq = dx * dx + dy * dy;
    if (distSq <= bestDistSq) {
      bestDistSq = distSq;
      bestName = h.name;
    }
  }

  return bestName;
}

function distanceToSegment(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq === 0) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = clamp(((px - x1) * vx + (py - y1) * vy) / lenSq, 0, 1);
  const projX = x1 + t * vx;
  const projY = y1 + t * vy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Hit-test regions in reverse paint order (callouts first, then redaction rectangles).
 */
export function hitTestRegions(
  regions,
  imgX,
  imgY,
  { zoom = 1, isTouch = false } = {}
) {
  const slopImg = (isTouch ? TOUCH_HIT_SLOP_PX * 0.65 : 8) / Math.max(zoom, 0.05);

  // Check top-most callouts first, then rectangular regions
  for (let pass = 0; pass < 2; pass += 1) {
    for (let i = regions.length - 1; i >= 0; i -= 1) {
      const r = regions[i];
      const isCallout = r.kind === 'arrow' || r.kind === 'badge';
      if ((pass === 0 && !isCallout) || (pass === 1 && isCallout)) {
        continue;
      }

      if (r.kind === 'arrow') {
        const dist = distanceToSegment(imgX, imgY, r.x, r.y, r.x2, r.y2);
        if (dist <= Math.max(10 / Math.max(zoom, 0.05), slopImg)) {
          return r;
        }
      } else if (r.kind === 'badge') {
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        const radius = Math.max(r.w, r.h) / 2 + slopImg * 0.5;
        if (Math.hypot(imgX - cx, imgY - cy) <= radius) {
          return r;
        }
      } else {
        if (
          imgX >= r.x - slopImg * 0.25 &&
          imgX <= r.x + r.w + slopImg * 0.25 &&
          imgY >= r.y - slopImg * 0.25 &&
          imgY <= r.y + r.h + slopImg * 0.25
        ) {
          return r;
        }
      }
    }
  }

  return null;
}

/**
 * Compute updated region geometry when dragging a resize handle or moving a region.
 */
export function applyRegionHandleResize(initialRegion, handle, imgX, imgY, imageWidth, imageHeight, minSize = 6) {
  if (initialRegion.kind === 'arrow') {
    if (handle === 'start') {
      return normalizeRegion(
        { ...initialRegion, x: imgX, y: imgY },
        imageWidth,
        imageHeight
      );
    }
    return normalizeRegion(
      { ...initialRegion, x2: imgX, y2: imgY },
      imageWidth,
      imageHeight
    );
  }

  let left = initialRegion.x;
  let top = initialRegion.y;
  let right = initialRegion.x + initialRegion.w;
  let bottom = initialRegion.y + initialRegion.h;

  const cx = clamp(Math.round(imgX), 0, imageWidth);
  const cy = clamp(Math.round(imgY), 0, imageHeight);

  if (handle.includes('w')) {
    left = Math.min(cx, right - minSize);
  }
  if (handle.includes('e')) {
    right = Math.max(cx, left + minSize);
  }
  if (handle.includes('n')) {
    top = Math.min(cy, bottom - minSize);
  }
  if (handle.includes('s')) {
    bottom = Math.max(cy, top + minSize);
  }

  if (initialRegion.kind === 'badge') {
    const size = Math.max(minSize * 2, Math.round(Math.max(right - left, bottom - top)));
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    return normalizeRegion(
      {
        ...initialRegion,
        x: centerX - size / 2,
        y: centerY - size / 2,
        w: size,
        h: size
      },
      imageWidth,
      imageHeight
    );
  }

  return normalizeRegion(
    {
      ...initialRegion,
      x: left,
      y: top,
      w: right - left,
      h: bottom - top
    },
    imageWidth,
    imageHeight
  );
}

export function applyRegionMove(initialRegion, dx, dy, imageWidth, imageHeight) {
  if (initialRegion.kind === 'arrow') {
    const minDx = -Math.min(initialRegion.x, initialRegion.x2);
    const maxDx = imageWidth - Math.max(initialRegion.x, initialRegion.x2);
    const minDy = -Math.min(initialRegion.y, initialRegion.y2);
    const maxDy = imageHeight - Math.max(initialRegion.y, initialRegion.y2);
    const clampedDx = clamp(Math.round(dx), minDx, maxDx);
    const clampedDy = clamp(Math.round(dy), minDy, maxDy);
    return normalizeRegion(
      {
        ...initialRegion,
        x: initialRegion.x + clampedDx,
        y: initialRegion.y + clampedDy,
        x2: initialRegion.x2 + clampedDx,
        y2: initialRegion.y2 + clampedDy
      },
      imageWidth,
      imageHeight
    );
  }

  const nextX = clamp(Math.round(initialRegion.x + dx), 0, Math.max(0, imageWidth - initialRegion.w));
  const nextY = clamp(Math.round(initialRegion.y + dy), 0, Math.max(0, imageHeight - initialRegion.h));
  return normalizeRegion(
    {
      ...initialRegion,
      x: nextX,
      y: nextY
    },
    imageWidth,
    imageHeight
  );
}
