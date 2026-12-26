import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditorState } from '../src/state.js';
import {
  createViewportState,
  syncCanvasResolution,
  screenToImage,
  imageToScreen,
  fitImageToViewport,
  setZoomAtPoint,
  formatZoomPercent
} from '../src/viewport.js';
import { attachCanvasInteractions } from '../src/interaction.js';
import '../src/app.js';

function createEventHub() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatch(type, eventObj) {
      const fns = listeners.get(type);
      if (!fns) return;
      for (const fn of fns) {
        fn(eventObj);
      }
    }
  };
}

test('HiDPI viewport projection preserves cursor anchor under zoom and avoids element.style writes', () => {
  const viewport = createViewportState();
  const mockCanvas = {
    width: 300,
    height: 150,
    dataset: { cursor: 'crosshair' },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 700 })
  };

  const resized = syncCanvasResolution(mockCanvas, viewport, 2);
  assert.equal(resized, true);
  assert.equal(mockCanvas.width, 2000);
  assert.equal(mockCanvas.height, 1400);
  assert.equal('style' in mockCanvas, false);

  fitImageToViewport(viewport, 1600, 900);
  assert.ok(viewport.zoom < 1 && viewport.zoom > 0.5);

  // Anchor image pixel under screen point (420, 310) across zoom
  const beforeImg = screenToImage(viewport, 420, 310);
  setZoomAtPoint(viewport, 2.0, 420, 310);
  const afterImg = screenToImage(viewport, 420, 310);
  assert.ok(Math.abs(beforeImg.x - afterImg.x) < 1e-6);
  assert.ok(Math.abs(beforeImg.y - afterImg.y) < 1e-6);

  const roundTrip = imageToScreen(viewport, afterImg.x, afterImg.y);
  assert.ok(Math.abs(roundTrip.x - 420) < 1e-6);
  assert.ok(Math.abs(roundTrip.y - 310) < 1e-6);
  assert.equal(formatZoomPercent(1.0), '100%');
});

test('attachCanvasInteractions handles pointer drag creation, mode switch, undo/redo, pinch zoom, and copy/save shortcuts', () => {
  const winHub = createEventHub();
  globalThis.window = {
    addEventListener: winHub.addEventListener,
    removeEventListener: winHub.removeEventListener,
    getSelection: () => ''
  };

  try {
    const canvasHub = createEventHub();
    const mockCanvas = {
      width: 1000,
      height: 700,
      dataset: { cursor: 'crosshair' },
      focus() {},
      setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 700 }),
      addEventListener: canvasHub.addEventListener,
      removeEventListener: canvasHub.removeEventListener
    };

    let state = createEditorState({ imageWidth: 1000, imageHeight: 700 });
    const viewport = createViewportState();
    viewport.cssWidth = 1000;
    viewport.cssHeight = 700;
    let draft = null;
    let copiedCount = 0;
    let savedCount = 0;
    let fitCount = 0;

    const detach = attachCanvasInteractions({
      canvas: mockCanvas,
      hasImage: () => true,
      getState: () => state,
      setState: (next) => {
        state = next;
      },
      getViewport: () => viewport,
      onViewportChange: () => {},
      onDraftChange: (d) => {
        draft = d;
      },
      onFitViewport: () => {
        fitCount += 1;
      },
      onCopyPng: () => {
        copiedCount += 1;
      },
      onSave: () => {
        savedCount += 1;
      }
    });

    // 1. Drag a blackout box from (100, 120) to (320, 150)
    canvasHub.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 120 });
    canvasHub.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 320, clientY: 150 });
    assert.ok(draft && draft.w === 220 && draft.h === 30);
    canvasHub.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 320, clientY: 150 });
    assert.equal(draft, null);
    assert.equal(state.regions.length, 1);
    assert.equal(state.regions[0].kind, 'blackout');

    // 2. Press '3' while selected -> switches region kind to 'blur', then '1' -> back to 'blackout'
    winHub.dispatch('keydown', { key: '3', code: 'Digit3', preventDefault() {} });
    assert.equal(state.regions[0].kind, 'blur');
    winHub.dispatch('keydown', { key: '1', code: 'Digit1', preventDefault() {} });
    assert.equal(state.regions[0].kind, 'blackout');

    // 3. Undo & Redo via ⌘Z / ⇧⌘Z
    winHub.dispatch('keydown', { key: 'z', metaKey: true, shiftKey: false, preventDefault() {} });
    assert.equal(state.regions[0].kind, 'blur');
    winHub.dispatch('keydown', { key: 'z', metaKey: true, shiftKey: true, preventDefault() {} });
    assert.equal(state.regions[0].kind, 'blackout');

    // 4. Two-finger touch pinch zoom doubles viewport zoom
    const initialZoom = viewport.zoom;
    canvasHub.dispatch('pointerdown', { pointerId: 10, pointerType: 'touch', clientX: 200, clientY: 200 });
    canvasHub.dispatch('pointerdown', { pointerId: 11, pointerType: 'touch', clientX: 300, clientY: 200 });
    canvasHub.dispatch('pointermove', { pointerId: 11, pointerType: 'touch', clientX: 400, clientY: 200 });
    canvasHub.dispatch('pointerup', { pointerId: 10, pointerType: 'touch', clientX: 200, clientY: 200 });
    canvasHub.dispatch('pointerup', { pointerId: 11, pointerType: 'touch', clientX: 400, clientY: 200 });
    assert.ok(viewport.zoom > initialZoom * 1.9);

    // 5. Fit ('0'), Copy ('⌘C'), Save ('⌘S'), Delete ('Backspace')
    winHub.dispatch('keydown', { key: '0', preventDefault() {} });
    winHub.dispatch('keydown', { key: 'c', metaKey: true, preventDefault() {} });
    winHub.dispatch('keydown', { key: 's', metaKey: true, preventDefault() {} });
    winHub.dispatch('keydown', { key: 'Backspace', preventDefault() {} });

    assert.equal(fitCount, 1);
    assert.equal(copiedCount, 1);
    assert.equal(savedCount, 1);
    assert.equal(state.regions.length, 0);

    detach();
  } finally {
    delete globalThis.window;
  }
});
