import { commitRegions } from './state.js';

export const DEFAULT_ACTIVE_TOOL = 'blackout';

export const SECRET_GUARD_MESSAGE =
  'SECURITY NOTE: LIGHT BLURS CAN BE RECONSTRUCTED — PRESS [1] FOR SOLID BLACKOUT ON KEYS & PASSWORDS';

/**
 * Determine whether a region matches the single-line text/credential blur heuristic:
 * kind === 'blur', h < 48 source px, and w / Math.max(h, 1) > 2.5.
 * @param {{ kind: string, w: number, h: number } | null | undefined} region
 * @returns {boolean}
 */
export function isCredentialShapedBlur(region) {
  if (!region || region.kind !== 'blur') return false;
  if (!(region.w > 0 && region.h > 0)) return false;
  return region.h < 48 && region.w / Math.max(region.h, 1) > 2.5;
}

/**
 * Evaluate all committed regions (plus optional live draft) for Secret Guard warning display.
 * @param {readonly object[]} regions
 * @param {object | null} [draftRegion]
 */
export function evaluateSecretGuard(regions, draftRegion = null) {
  const flaggedIds = [];
  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i];
    if (isCredentialShapedBlur(r)) {
      flaggedIds.push(r.id);
    }
  }
  const draftFlagged = isCredentialShapedBlur(draftRegion);
  return {
    triggered: flaggedIds.length > 0 || draftFlagged,
    flaggedIds,
    message: SECRET_GUARD_MESSAGE
  };
}

/**
 * Upgrade either the selected credential-shaped blur (or all credential-shaped blurs) to solid blackout.
 */
export function upgradeFlaggedBlursToBlackout(state) {
  const selected = state.selectedId
    ? state.regions.find((r) => r.id === state.selectedId)
    : null;

  if (selected && selected.kind === 'blur') {
    const nextRegions = state.regions.map((r) =>
      r.id === selected.id ? Object.freeze({ ...r, kind: 'blackout' }) : r
    );
    const committed = commitRegions(state, nextRegions, selected.id);
    return Object.freeze({ ...committed, activeTool: 'blackout' });
  }

  let changed = false;
  const nextRegions = state.regions.map((r) => {
    if (isCredentialShapedBlur(r)) {
      changed = true;
      return Object.freeze({ ...r, kind: 'blackout' });
    }
    return r;
  });

  if (!changed) return state;
  const committed = commitRegions(state, nextRegions, state.selectedId);
  return Object.freeze({ ...committed, activeTool: 'blackout' });
}
