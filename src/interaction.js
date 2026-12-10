import {
  RECT_KINDS,
  addRegion,
  selectRegion,
  setActiveTool,
  switchSelectedRegionKind,
  deleteSelectedRegion,
  undo,
  redo,
  commitRegions,
  normalizeRegion,
  getNextBadgeStepNumber,
  hitTestRegionHandles,
  hitTestRegions,
  applyRegionHandleResize,
  applyRegionMove
} from './state.js';
import {
  screenToImage,
  setZoomAtPoint,
  panViewportBy,
  handleToCursor,
  setCanvasCursor
} from './viewport.js';

const KEY_TO_TOOL = {
  '1': 'blackout',
  '2': 'pixelate',
  '3': 'blur',
  '4': 'spotlight',
  '5': 'arrow',
  '6': 'badge'
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function getCanvasOffset(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: clientX - rect.left,
    y: clientY - rect.top
  };
}

function isNearRectPerimeter(region, imgX, imgY, thresholdImg) {
  const { x, y, w, h } = region;
  const insideOuter =
    imgX >= x - thresholdImg &&
    imgX <= x + w + thresholdImg &&
    imgY >= y - thresholdImg &&
    imgY <= y + h + thresholdImg;
  const insideInner =
    imgX > x + thresholdImg &&
    imgX < x + w - thresholdImg &&
    imgY > y + thresholdImg &&
    imgY < y + h - thresholdImg;
  return insideOuter && !insideInner;
}

function hitTestInteractiveRegions(regions, activeTool, imgX, imgY, { zoom, isTouch }) {
  // Allow drawing redactions or placing callouts inside an unselected spotlight interior
  const borderThreshold = (isTouch ? 24 : 14) / Math.max(zoom, 0.05);
  const candidate = hitTestRegions(regions, imgX, imgY, { zoom, isTouch });
  if (!candidate) return null;

  if (candidate.kind === 'spotlight' && activeTool !== 'spotlight') {
    if (isNearRectPerimeter(candidate, imgX, imgY, borderThreshold)) {
      return candidate;
    }
    // Check if there is a non-spotlight region underneath this point
    const withoutSpotlights = regions.filter((r) => r.kind !== 'spotlight');
    return hitTestRegions(withoutSpotlights, imgX, imgY, { zoom, isTouch });
  }

  if (activeTool === 'badge' && candidate.kind !== 'badge') {
    return null;
  }

  return candidate;
}

/**
 * Bind pointer, wheel, and keyboard interactions to the redaction workbench.
 */
export function attachCanvasInteractions({
  canvas,
  hasImage,
  getState,
  setState,
  getViewport,
  onViewportChange,
  onDraftChange,
  onFitViewport,
  onCopyPng,
  onSave
}) {
  let spaceHeld = false;
  let gesture = null;
  const activeTouches = new Map();
  let pinchRef = null;

  function updateHoverCursor(screenX, screenY, isTouch = false) {
    if (!hasImage()) {
      setCanvasCursor(canvas, 'crosshair');
      return;
    }
    if (spaceHeld) {
      setCanvasCursor(canvas, gesture && gesture.type === 'pan' ? 'grabbing' : 'grab');
      return;
    }

    const state = getState();
    const viewport = getViewport();
    const imgPt = screenToImage(viewport, screenX, screenY);

    if (state.selectedId) {
      const selected = state.regions.find((r) => r.id === state.selectedId);
      if (selected) {
        const handle = hitTestRegionHandles(selected, imgPt.x, imgPt.y, {
          zoom: viewport.zoom,
          isTouch
        });
        if (handle) {
          setCanvasCursor(canvas, handleToCursor(handle));
          return;
        }
      }
    }

    const hovered = hitTestInteractiveRegions(
      state.regions,
      state.activeTool,
      imgPt.x,
      imgPt.y,
      { zoom: viewport.zoom, isTouch }
    );
    if (hovered) {
      setCanvasCursor(canvas, 'move');
      return;
    }

    setCanvasCursor(canvas, state.activeTool === 'badge' ? 'pointer' : 'crosshair');
  }

  function handlePointerDown(event) {
    if (!hasImage()) return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) {
      return;
    }

    canvas.focus({ preventScroll: true });
    const pt = getCanvasOffset(canvas, event.clientX, event.clientY);
    const viewport = getViewport();
    const state = getState();
    const isTouch = event.pointerType === 'touch';

    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not have active capture IDs
    }

    if (isTouch) {
      activeTouches.set(event.pointerId, pt);
      if (activeTouches.size === 2) {
        // Switch immediately to two-finger pinch-zoom + pan
        if (gesture && gesture.type === 'create') {
          onDraftChange(null);
        }
        gesture = null;
        const pts = Array.from(activeTouches.values());
        pinchRef = {
          dist: Math.max(8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)),
          midX: (pts[0].x + pts[1].x) * 0.5,
          midY: (pts[0].y + pts[1].y) * 0.5,
          zoom: viewport.zoom
        };
        return;
      }
    }

    if (spaceHeld || event.button === 1) {
      gesture = {
        type: 'pan',
        pointerId: event.pointerId,
        lastX: pt.x,
        lastY: pt.y
      };
      setCanvasCursor(canvas, 'grabbing');
      return;
    }

    const imgPt = screenToImage(viewport, pt.x, pt.y);

    // 1. Check resize handles on currently selected region
    if (state.selectedId) {
      const selected = state.regions.find((r) => r.id === state.selectedId);
      if (selected) {
        const handle = hitTestRegionHandles(selected, imgPt.x, imgPt.y, {
          zoom: viewport.zoom,
          isTouch
        });
        if (handle) {
          gesture = {
            type: 'resize',
            pointerId: event.pointerId,
            handle,
            regionId: selected.id,
            initialRegion: selected,
            startRegions: state.regions,
            changed: false
          };
          setCanvasCursor(canvas, handleToCursor(handle));
          return;
        }
      }
    }

    // 2. Check existing region selection / drag-move
    const hitRegion = hitTestInteractiveRegions(
      state.regions,
      state.activeTool,
      imgPt.x,
      imgPt.y,
      { zoom: viewport.zoom, isTouch }
    );
    if (hitRegion) {
      if (state.selectedId !== hitRegion.id) {
        setState(selectRegion(state, hitRegion.id));
      }
      gesture = {
        type: 'move',
        pointerId: event.pointerId,
        regionId: hitRegion.id,
        initialRegion: hitRegion,
        startImgX: imgPt.x,
        startImgY: imgPt.y,
        startRegions: getState().regions,
        changed: false
      };
      setCanvasCursor(canvas, 'move');
      return;
    }

    // 3. Place instant numbered badge or begin drag-creation
    if (state.activeTool === 'badge') {
      const diameter = clamp(
        Math.round(Math.min(state.imageWidth, state.imageHeight) * 0.044),
        28,
        56
      );
      const cx = clamp(Math.round(imgPt.x), diameter / 2, Math.max(diameter / 2, state.imageWidth - diameter / 2));
      const cy = clamp(Math.round(imgPt.y), diameter / 2, Math.max(diameter / 2, state.imageHeight - diameter / 2));
      const nextState = addRegion(state, {
        kind: 'badge',
        x: cx - diameter / 2,
        y: cy - diameter / 2,
        w: diameter,
        h: diameter,
        stepNumber: getNextBadgeStepNumber(state.regions)
      });
      setState(nextState);
      return;
    }

    const clampedStartX = clamp(Math.round(imgPt.x), 0, state.imageWidth);
    const clampedStartY = clamp(Math.round(imgPt.y), 0, state.imageHeight);

    gesture = {
      type: 'create',
      pointerId: event.pointerId,
      tool: state.activeTool,
      startImgX: clampedStartX,
      startImgY: clampedStartY,
      currentDraft: null
    };
  }

  function handlePointerMove(event) {
    if (!hasImage()) return;
    const pt = getCanvasOffset(canvas, event.clientX, event.clientY);
    const viewport = getViewport();

    if (event.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
      activeTouches.set(event.pointerId, pt);
      if (activeTouches.size === 2 && pinchRef) {
        const pts = Array.from(activeTouches.values());
        const dist = Math.max(8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;

        panViewportBy(viewport, midX - pinchRef.midX, midY - pinchRef.midY);
        setZoomAtPoint(viewport, pinchRef.zoom * (dist / pinchRef.dist), midX, midY);
        pinchRef.midX = midX;
        pinchRef.midY = midY;
        onViewportChange();
        return;
      }
    }

    if (!gesture || gesture.pointerId !== event.pointerId) {
      updateHoverCursor(pt.x, pt.y, event.pointerType === 'touch');
      return;
    }

    if (gesture.type === 'pan') {
      panViewportBy(viewport, pt.x - gesture.lastX, pt.y - gesture.lastY);
      gesture.lastX = pt.x;
      gesture.lastY = pt.y;
      onViewportChange();
      return;
    }

    const state = getState();
    const imgPt = screenToImage(viewport, pt.x, pt.y);

    if (gesture.type === 'resize') {
      const resized = applyRegionHandleResize(
        gesture.initialRegion,
        gesture.handle,
        imgPt.x,
        imgPt.y,
        state.imageWidth,
        state.imageHeight
      );
      gesture.changed = true;
      gesture.latestRegion = resized;
      const previewRegions = gesture.startRegions.map((r) =>
        r.id === gesture.regionId ? resized : r
      );
      setState(
        Object.freeze({
          ...state,
          regions: Object.freeze(previewRegions)
        }),
        { preview: true }
      );
      return;
    }

    if (gesture.type === 'move') {
      const dx = imgPt.x - gesture.startImgX;
      const dy = imgPt.y - gesture.startImgY;
      if (!gesture.changed && Math.hypot(dx, dy) < 1.5) {
        return;
      }
      const moved = applyRegionMove(
        gesture.initialRegion,
        dx,
        dy,
        state.imageWidth,
        state.imageHeight
      );
      gesture.changed = true;
      gesture.latestRegion = moved;
      const previewRegions = gesture.startRegions.map((r) =>
        r.id === gesture.regionId ? moved : r
      );
      setState(
        Object.freeze({
          ...state,
          regions: Object.freeze(previewRegions)
        }),
        { preview: true }
      );
      return;
    }

    if (gesture.type === 'create') {
      const curX = clamp(Math.round(imgPt.x), 0, state.imageWidth);
      const curY = clamp(Math.round(imgPt.y), 0, state.imageHeight);

      if (gesture.tool === 'arrow') {
        const draft = normalizeRegion(
          {
            id: '__draft__',
            kind: 'arrow',
            x: gesture.startImgX,
            y: gesture.startImgY,
            x2: curX,
            y2: curY
          },
          state.imageWidth,
          state.imageHeight
        );
        gesture.currentDraft = draft;
        onDraftChange(draft);
      } else {
        const draft = normalizeRegion(
          {
            id: '__draft__',
            kind: gesture.tool,
            x: gesture.startImgX,
            y: gesture.startImgY,
            w: curX - gesture.startImgX,
            h: curY - gesture.startImgY
          },
          state.imageWidth,
          state.imageHeight
        );
        gesture.currentDraft = draft;
        onDraftChange(draft);
      }
    }
  }

  function finishPointer(event) {
    if (event.pointerType === 'touch') {
      activeTouches.delete(event.pointerId);
      if (activeTouches.size < 2) {
        pinchRef = null;
      }
    }

    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }

    const active = gesture;
    gesture = null;

    if (active.type === 'pan') {
      setCanvasCursor(canvas, spaceHeld ? 'grab' : 'crosshair');
      return;
    }

    const state = getState();

    if ((active.type === 'resize' || active.type === 'move') && active.changed && active.latestRegion) {
      const baseState = Object.freeze({
        ...state,
        regions: active.startRegions
      });
      const finalRegions = active.startRegions.map((r) =>
        r.id === active.regionId ? active.latestRegion : r
      );
      setState(commitRegions(baseState, finalRegions, active.regionId));
      return;
    }

    if (active.type === 'create') {
      const draft = active.currentDraft;
      onDraftChange(null);

      if (!draft) {
        // Click on empty space clears current selection
        if (state.selectedId !== null) {
          setState(selectRegion(state, null));
        }
        return;
      }

      if (draft.kind === 'arrow') {
        if (Math.hypot(draft.x2 - draft.x, draft.y2 - draft.y) >= 8) {
          setState(
            addRegion(state, {
              kind: 'arrow',
              x: draft.x,
              y: draft.y,
              x2: draft.x2,
              y2: draft.y2
            })
          );
        } else if (state.selectedId !== null) {
          setState(selectRegion(state, null));
        }
      } else if (RECT_KINDS.has(draft.kind)) {
        if (draft.w >= 6 && draft.h >= 6) {
          setState(
            addRegion(state, {
              kind: draft.kind,
              x: draft.x,
              y: draft.y,
              w: draft.w,
              h: draft.h
            })
          );
        } else if (state.selectedId !== null) {
          setState(selectRegion(state, null));
        }
      }
    }
  }

  function handleWheel(event) {
    if (!hasImage()) return;
    event.preventDefault();
    const pt = getCanvasOffset(canvas, event.clientX, event.clientY);
    const viewport = getViewport();
    const sensitivity = event.ctrlKey ? 0.008 : 0.002;
    const factor = Math.exp(-event.deltaY * sensitivity);
    setZoomAtPoint(viewport, viewport.zoom * factor, pt.x, pt.y);
    onViewportChange();
  }

  function isTextInputTarget(target) {
    if (!target || typeof target.tagName !== 'string') return false;
    const tag = target.tagName.toUpperCase();
    return (
      (tag === 'INPUT' && target.type !== 'file' && target.type !== 'button') ||
      tag === 'TEXTAREA' ||
      target.isContentEditable
    );
  }

  function handleKeyDown(event) {
    if (isTextInputTarget(event.target)) return;

    if (event.code === 'Space' && !event.repeat) {
      if (hasImage()) {
        event.preventDefault();
        spaceHeld = true;
        setCanvasCursor(canvas, gesture && gesture.type === 'pan' ? 'grabbing' : 'grab');
      }
      return;
    }

    const mod = event.metaKey || event.ctrlKey;

    if (mod && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'z') {
        if (!hasImage()) return;
        event.preventDefault();
        const state = getState();
        setState(event.shiftKey ? redo(state) : undo(state));
        return;
      }
      if (key === 'y') {
        if (!hasImage()) return;
        event.preventDefault();
        setState(redo(getState()));
        return;
      }
      if (key === 'c' && !event.shiftKey) {
        const domSelection = typeof window.getSelection === 'function' ? String(window.getSelection()) : '';
        if (!domSelection && hasImage()) {
          event.preventDefault();
          onCopyPng();
        }
        return;
      }
      if (key === 's' && !event.shiftKey) {
        if (!hasImage()) return;
        event.preventDefault();
        onSave();
        return;
      }
      return;
    }

    if (event.altKey) return;

    if (KEY_TO_TOOL[event.key]) {
      event.preventDefault();
      const nextTool = KEY_TO_TOOL[event.key];
      const state = getState();
      if (RECT_KINDS.has(nextTool)) {
        setState(switchSelectedRegionKind(state, nextTool));
      } else {
        setState(setActiveTool(state, nextTool, { clearSelection: true }));
      }
      return;
    }

    if (!hasImage()) return;

    if (event.key === '0') {
      event.preventDefault();
      onFitViewport();
      return;
    }

    if (event.key === 'Backspace' || event.key === 'Delete') {
      const state = getState();
      if (state.selectedId) {
        event.preventDefault();
        setState(deleteSelectedRegion(state));
      }
      return;
    }

    if (event.key === 'Escape') {
      if (gesture && gesture.type === 'create') {
        gesture = null;
        onDraftChange(null);
        return;
      }
      const state = getState();
      if (state.selectedId) {
        setState(selectRegion(state, null));
      }
    }
  }

  function handleKeyUp(event) {
    if (event.code === 'Space') {
      spaceHeld = false;
      if (!gesture) {
        setCanvasCursor(canvas, 'crosshair');
      }
    }
  }

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', finishPointer);
  canvas.addEventListener('wheel', handleWheel, { passive: false });
  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);

  return () => {
    canvas.removeEventListener('pointerdown', handlePointerDown);
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('pointerup', finishPointer);
    canvas.removeEventListener('pointercancel', finishPointer);
    canvas.removeEventListener('wheel', handleWheel);
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('keyup', handleKeyUp);
  };
}
