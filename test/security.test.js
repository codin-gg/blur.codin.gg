import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditorState, addRegion, selectRegion } from '../src/state.js';
import {
  DEFAULT_ACTIVE_TOOL,
  isCredentialShapedBlur,
  evaluateSecretGuard,
  upgradeFlaggedBlursToBlackout
} from '../src/security.js';

test('Secret Guard flags single-line blur boxes (h < 48 and w/h > 2.5) and clears on blackout conversion', () => {
  let state = createEditorState({ imageWidth: 1200, imageHeight: 740 });
  assert.equal(state.activeTool, DEFAULT_ACTIVE_TOOL);

  // Single-line API key blur: 240x28 -> h < 48 and 240/28 = 8.57 > 2.5
  state = addRegion(state, { kind: 'blur', x: 100, y: 120, w: 240, h: 28 });
  assert.equal(isCredentialShapedBlur(state.regions[0]), true);
  assert.equal(evaluateSecretGuard(state.regions).triggered, true);

  // Large avatar/photo blur: 180x180 -> h >= 48 and aspect 1.0 -> not flagged
  assert.equal(isCredentialShapedBlur({ kind: 'blur', w: 180, h: 180 }), false);
  // Solid blackout on single line -> not flagged
  assert.equal(isCredentialShapedBlur({ kind: 'blackout', w: 240, h: 28 }), false);

  // Upgrading clears Secret Guard warning
  state = selectRegion(state, null);
  state = upgradeFlaggedBlursToBlackout(state);
  assert.equal(state.regions[0].kind, 'blackout');
  assert.equal(evaluateSecretGuard(state.regions).triggered, false);
});
