export const MIN_ZOOM = 0.08;
export const MAX_ZOOM = 8.0;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function createViewportState() {
  return {
    zoom: 1,
    panX: 0,
    panY: 0,
    cssWidth: 800,
    cssHeight: 600,
    dpr: 1
  };
}

/**
 * Synchronize canvas backing store dimensions to CSS layout box * devicePixelRatio
 * without touching element.style.* (strict style-src 'self' compliant).
 */
export function syncCanvasResolution(canvas, viewport, dpr = 1) {
  const rect = canvas.getBoundingClientRect();
  const cssWidth = Math.max(1, rect.width);
  const cssHeight = Math.max(1, rect.height);
  const safeDpr = Math.max(1, Number(dpr) || 1);

  const pixelWidth = Math.max(1, Math.round(cssWidth * safeDpr));
  const pixelHeight = Math.max(1, Math.round(cssHeight * safeDpr));

  let resized = false;
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    resized = true;
  }

  viewport.cssWidth = cssWidth;
  viewport.cssHeight = cssHeight;
  viewport.dpr = safeDpr;
  return resized;
}

export function screenToImage(viewport, screenX, screenY) {
  return {
    x: (screenX - viewport.panX) / viewport.zoom,
    y: (screenY - viewport.panY) / viewport.zoom
  };
}

export function imageToScreen(viewport, imgX, imgY) {
  return {
    x: viewport.panX + imgX * viewport.zoom,
    y: viewport.panY + imgY * viewport.zoom
  };
}

export function fitImageToViewport(viewport, imageWidth, imageHeight, padding = 28) {
  if (imageWidth <= 0 || imageHeight <= 0) return viewport;

  const availW = Math.max(48, viewport.cssWidth - padding * 2);
  const availH = Math.max(48, viewport.cssHeight - padding * 2);
  const fitScale = Math.min(1, availW / imageWidth, availH / imageHeight);
  const zoom = clamp(fitScale, MIN_ZOOM, MAX_ZOOM);

  viewport.zoom = zoom;
  viewport.panX = Math.round((viewport.cssWidth - imageWidth * zoom) * 0.5);
  viewport.panY = Math.round((viewport.cssHeight - imageHeight * zoom) * 0.5);
  return viewport;
}

export function setZoomAtPoint(
  viewport,
  targetZoom,
  anchorScreenX = viewport.cssWidth * 0.5,
  anchorScreenY = viewport.cssHeight * 0.5
) {
  const nextZoom = clamp(targetZoom, MIN_ZOOM, MAX_ZOOM);
  const imgPt = screenToImage(viewport, anchorScreenX, anchorScreenY);

  viewport.zoom = nextZoom;
  viewport.panX = anchorScreenX - imgPt.x * nextZoom;
  viewport.panY = anchorScreenY - imgPt.y * nextZoom;
  return viewport;
}

export function panViewportBy(viewport, deltaScreenX, deltaScreenY) {
  viewport.panX += deltaScreenX;
  viewport.panY += deltaScreenY;
  return viewport;
}

export function formatZoomPercent(zoom) {
  return `${Math.round(zoom * 100)}%`;
}

export function handleToCursor(handle) {
  switch (handle) {
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    case 'n':
    case 's':
      return 'ns-resize';
    case 'e':
    case 'w':
      return 'ew-resize';
    case 'start':
    case 'end':
      return 'pointer';
    default:
      return 'crosshair';
  }
}

export function setCanvasCursor(canvas, cursorName) {
  if (canvas && canvas.dataset.cursor !== cursorName) {
    canvas.dataset.cursor = cursorName;
  }
}
