import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_UNDO_STEPS,
  TOUCH_HIT_SLOP_PX,
  createEditorState,
  addRegion,
  undo,
  redo,
  switchSelectedRegionKind,
  deleteSelectedRegion,
  hitTestRegionHandles,
  hitTestRegions,
  applyRegionHandleResize,
  applyRegionMove,
  formatBadgeNumber
} from '../src/state.js';

test('undo/redo stack enforces 100-step cap and immutable branching', () => {
  let state = createEditorState({ imageWidth: 1000, imageHeight: 800 });

  for (let i = 0; i < 115; i += 1) {
    state = addRegion(state, {
      kind: 'blackout',
      x: i * 4,
      y: 20,
      w: 40,
      h: 20
    });
  }

  assert.equal(state.regions.length, 115);
  assert.equal(state.past.length, MAX_UNDO_STEPS);

  // Undo all 100 available steps
  let rewound = state;
  for (let i = 0; i < 105; i += 1) {
    rewound = undo(rewound);
  }
  assert.equal(rewound.regions.length, 15);
  assert.equal(rewound.past.length, 0);
  assert.equal(rewound.future.length, MAX_UNDO_STEPS);

  // Redo 3 steps, then branch history
  let forward = redo(redo(redo(rewound)));
  assert.equal(forward.regions.length, 18);
  assert.equal(forward.future.length, 97);

  forward = addRegion(forward, { kind: 'pixelate', x: 100, y: 100, w: 60, h: 40 });
  assert.equal(forward.future.length, 0);
  assert.equal(forward.regions.length, 19);
});

test('selected region supports 1-4 mode switching, deletion, and auto-incrementing 01 badges', () => {
  let state = createEditorState({ imageWidth: 800, imageHeight: 600 });
  state = addRegion(state, { kind: 'blur', x: 50, y: 60, w: 200, h: 30 });
  const blurId = state.selectedId;
  assert.ok(blurId);

  state = switchSelectedRegionKind(state, 'blackout');
  assert.equal(state.regions[0].kind, 'blackout');
  assert.equal(state.activeTool, 'blackout');

  state = switchSelectedRegionKind(state, 'spotlight');
  assert.equal(state.regions[0].kind, 'spotlight');

  // Auto-incrementing badges
  state = addRegion(state, { kind: 'badge', x: 120, y: 120, w: 32, h: 32 });
  state = addRegion(state, { kind: 'badge', x: 220, y: 160, w: 32, h: 32 });
  const badges = state.regions.filter((r) => r.kind === 'badge');
  assert.equal(badges[0].stepNumber, 1);
  assert.equal(badges[1].stepNumber, 2);
  assert.equal(formatBadgeNumber(badges[0].stepNumber), '01');
  assert.equal(formatBadgeNumber(badges[1].stepNumber), '02');

  // Delete currently selected badge #2
  state = deleteSelectedRegion(state);
  assert.equal(state.regions.length, 2);
  assert.equal(state.selectedId, null);
});

test('8-handle resize, move clamping, and >= 24px mobile touch hit-slop work accurately', () => {
  assert.ok(TOUCH_HIT_SLOP_PX >= 24);

  let state = createEditorState({ imageWidth: 500, imageHeight: 400 });
  state = addRegion(state, { kind: 'blackout', x: 100, y: 100, w: 120, h: 80 });
  const region = state.regions[0];

  // At 0.5x zoom, 24px screen distance corresponds to 48px in source image space:
  // A touch 22 screen px (44 image px) away from SE corner (220, 180) hits on touch, misses on desktop!
  const touchHit = hitTestRegionHandles(region, 220 + 44, 180, { zoom: 0.5, isTouch: true });
  const desktopHit = hitTestRegionHandles(region, 220 + 44, 180, { zoom: 0.5, isTouch: false });
  assert.equal(touchHit, 'se');
  assert.equal(desktopHit, null);

  // Resize via NW handle and clamp to bounds
  const resized = applyRegionHandleResize(region, 'nw', -30, 50, 500, 400);
  assert.equal(resized.x, 0);
  assert.equal(resized.y, 50);
  assert.equal(resized.w, 220);
  assert.equal(resized.h, 130);

  // Move clamped against right/bottom edge
  const moved = applyRegionMove(region, 999, 999, 500, 400);
  assert.equal(moved.x, 500 - 120);
  assert.equal(moved.y, 400 - 80);

  // Hit-testing prioritizes top callout over underlying rectangle
  state = addRegion(state, { kind: 'arrow', x: 110, y: 110, x2: 200, y2: 160, w: 90, h: 50 });
  const hit = hitTestRegions(state.regions, 155, 135, { zoom: 1, isTouch: false });
  assert.equal(hit.kind, 'arrow');
});
