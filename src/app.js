import { extractImageFromDataTransfer, ingestImageBlob } from './ingest.js';
import { generateSyntheticSampleFile } from './sample.js';
import {
  createEditorState,
  setActiveTool,
  deleteSelectedRegion,
  undo,
  redo
} from './state.js';
import {
  createViewportState,
  syncCanvasResolution,
  fitImageToViewport,
  setZoomAtPoint,
  formatZoomPercent
} from './viewport.js';
import { attachCanvasInteractions } from './interaction.js';
import {
  extractSourcePixels,
  renderFlattenedCanvas,
  renderInteractiveViewport
} from './redactor.js';
import {
  evaluateSecretGuard,
  upgradeFlaggedBlursToBlackout
} from './security.js';
import { exportCleanImage } from './export.js';

function initWorkbench() {
  const appEl = document.getElementById('app');
  const canvasStageEl = document.getElementById('canvas-stage');
  const canvas = document.getElementById('editor-canvas');
  const fileInput = document.getElementById('file-input');

  const btnLoadSample = document.getElementById('btn-load-sample');
  const btnEmptySample = document.getElementById('btn-empty-sample');
  const btnBrowseFile = document.getElementById('btn-browse-file');
  const btnOpenToolbar = document.getElementById('btn-open-toolbar');
  const dropCard = document.getElementById('drop-card');
  const btnReset = document.getElementById('btn-reset');

  const btnUndo = document.getElementById('btn-undo');
  const btnRedo = document.getElementById('btn-redo');
  const btnDelete = document.getElementById('btn-delete');
  const btnZoomFit = document.getElementById('btn-zoom-fit');
  const btnZoom100 = document.getElementById('btn-zoom-100');
  const btnCopyPng = document.getElementById('btn-copy-png');
  const btnSave = document.getElementById('btn-save');
  const exportFormatSelect = document.getElementById('export-format');
  const optWebp = document.getElementById('opt-webp');

  const toolButtons = Array.from(document.querySelectorAll('[data-tool-btn]'));

  const telemetryCanvas = document.getElementById('telemetry-canvas');
  const telemetryZoom = document.getElementById('telemetry-zoom');
  const telemetryRegions = document.getElementById('telemetry-regions');
  const telemetryExif = document.getElementById('telemetry-exif');
  const statusToast = document.getElementById('status-toast');

  const secretGuardBanner = document.getElementById('secret-guard-banner');
  const btnUpgradeBlackout = document.getElementById('btn-upgrade-blackout');

  let sourceBitmap = null;
  let sourcePixels = null;
  let state = createEditorState();
  let draftRegion = null;
  const viewport = createViewportState();

  let cachedRegionsRef = null;
  let cachedDraftRef = null;
  let cachedFlattenedCanvas = null;
  let toastTimer = null;
  let dragCounter = 0;

  function showToast(text, tone = 'verified', durationMs = 3200) {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    statusToast.textContent = text;
    statusToast.dataset.tone = tone;
    statusToast.hidden = false;

    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        statusToast.hidden = true;
        toastTimer = null;
      }, durationMs);
    }
  }

  function markWebpUnavailable() {
    if (!optWebp) return;
    optWebp.disabled = true;
    optWebp.textContent = 'WEBP (UNAVAILABLE)';
    if (exportFormatSelect.value === 'image/webp') {
      exportFormatSelect.value = 'image/png';
    }
  }

  function probePlatformWebpEncodeSupport() {
    try {
      const probe = document.createElement('canvas');
      probe.width = 2;
      probe.height = 2;
      probe.toBlob((blob) => {
        if (!blob || blob.type !== 'image/webp') {
          markWebpUnavailable();
        }
      }, 'image/webp', 0.9);
    } catch {
      markWebpUnavailable();
    }
  }

  function syncToolbarAndTelemetry() {
    const loaded = Boolean(sourceBitmap);
    appEl.dataset.hasImage = loaded ? 'true' : 'false';
    appEl.dataset.tool = state.activeTool;
    btnReset.disabled = !loaded;

    for (let i = 0; i < toolButtons.length; i += 1) {
      const btn = toolButtons[i];
      const active = btn.dataset.toolBtn === state.activeTool;
      btn.dataset.active = active ? 'true' : 'false';
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    btnUndo.disabled = !loaded || state.past.length === 0;
    btnRedo.disabled = !loaded || state.future.length === 0;
    btnDelete.disabled = !loaded || !state.selectedId;
    btnCopyPng.disabled = !loaded;
    btnSave.disabled = !loaded;

    telemetryCanvas.textContent = loaded ? `${state.imageWidth}\u00D7${state.imageHeight}` : '\u2014';
    telemetryZoom.textContent = loaded ? formatZoomPercent(viewport.zoom) : '100%';
    telemetryRegions.textContent = String(state.regions.length);

    const guard = loaded
      ? evaluateSecretGuard(state.regions, draftRegion)
      : { triggered: false };
    secretGuardBanner.hidden = !guard.triggered;
  }

  function ensureFlattenedPreview() {
    if (!sourceBitmap) {
      cachedFlattenedCanvas = null;
      cachedRegionsRef = null;
      cachedDraftRef = null;
      return;
    }

    if (cachedFlattenedCanvas && cachedRegionsRef === state.regions && cachedDraftRef === draftRegion) {
      return;
    }

    const activeRegions = draftRegion ? [...state.regions, draftRegion] : state.regions;
    cachedFlattenedCanvas = renderFlattenedCanvas(sourceBitmap, activeRegions, sourcePixels);
    cachedRegionsRef = state.regions;
    cachedDraftRef = draftRegion;
  }

  function requestRender() {
    syncToolbarAndTelemetry();
    if (!sourceBitmap) return;

    syncCanvasResolution(canvas, viewport, window.devicePixelRatio || 1);
    ensureFlattenedPreview();

    const activeRegions = draftRegion ? [...state.regions, draftRegion] : state.regions;
    renderInteractiveViewport({
      canvas,
      flattenedCanvas: cachedFlattenedCanvas,
      viewport,
      regions: activeRegions,
      selectedId: draftRegion ? null : state.selectedId,
      draftRegion
    });
  }

  function updateState(nextState) {
    state = nextState;
    requestRender();
  }

  function updateDraft(nextDraft) {
    draftRegion = nextDraft;
    requestRender();
  }

  async function loadBlobIntoWorkbench(blob, sourceLabel = 'IMAGE') {
    try {
      const ingested = await ingestImageBlob(blob);

      if (sourceBitmap && typeof sourceBitmap.close === 'function') {
        sourceBitmap.close();
      }

      sourceBitmap = ingested.bitmap;
      sourcePixels = extractSourcePixels(sourceBitmap);
      draftRegion = null;
      cachedFlattenedCanvas = null;
      cachedRegionsRef = null;
      cachedDraftRef = null;

      state = createEditorState({
        imageWidth: ingested.width,
        imageHeight: ingested.height
      });

      telemetryExif.textContent = ingested.exifSummary.label;
      telemetryExif.dataset.exifState = ingested.exifSummary.state;

      // Reveal canvas stage prior to measuring bounding box for Fit zoom
      appEl.dataset.hasImage = 'true';
      syncCanvasResolution(canvas, viewport, window.devicePixelRatio || 1);
      fitImageToViewport(viewport, ingested.width, ingested.height);

      requestRender();
      canvas.focus({ preventScroll: true });

      const auditTone = ingested.exifSummary.state === 'clean' ? 'verified' : 'warn';
      showToast(
        `${sourceLabel} LOADED (${ingested.width}\u00D7${ingested.height}) \u00B7 EXIF: ${ingested.exifSummary.label}`,
        auditTone,
        3600
      );
    } catch (err) {
      showToast(
        `INGEST ERROR: ${err instanceof Error ? err.message : 'UNSUPPORTED IMAGE'}`,
        'error',
        4200
      );
    }
  }

  function resetWorkbench() {
    if (sourceBitmap && typeof sourceBitmap.close === 'function') {
      sourceBitmap.close();
    }
    sourceBitmap = null;
    sourcePixels = null;
    draftRegion = null;
    cachedFlattenedCanvas = null;
    cachedRegionsRef = null;
    cachedDraftRef = null;
    state = createEditorState();

    telemetryExif.textContent = '\u2014';
    telemetryExif.dataset.exifState = 'idle';
    statusToast.hidden = true;
    syncToolbarAndTelemetry();
  }

  async function handleCopyCleanPng() {
    if (!sourceBitmap) return;
    try {
      const result = await exportCleanImage({
        sourceBitmap,
        sourcePixels,
        regions: state.regions,
        requestedMime: 'image/png'
      });

      if (
        !navigator.clipboard ||
        typeof navigator.clipboard.write !== 'function' ||
        typeof ClipboardItem === 'undefined'
      ) {
        throw new Error('Clipboard image API unavailable — use Save (⌘S)');
      }

      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': result.blob })
      ]);

      showToast('COPIED CLEAN PNG \u00B7 0-EXIF VERIFIED', 'verified', 3200);
    } catch (err) {
      showToast(
        `COPY FAILED: ${err instanceof Error ? err.message : 'CLIPBOARD DENIED'}`,
        'error',
        4200
      );
    }
  }

  async function handleSaveCleanFile() {
    if (!sourceBitmap) return;
    try {
      const requestedMime = exportFormatSelect.value || 'image/png';
      const result = await exportCleanImage({
        sourceBitmap,
        sourcePixels,
        regions: state.regions,
        requestedMime
      });

      if (result.webpFallbackUsed) {
        markWebpUnavailable();
      }

      const blobUrl = URL.createObjectURL(result.blob);
      const link = document.createElement('a');
      link.className = 'visually-hidden';
      link.href = blobUrl;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

      if (result.webpFallbackUsed) {
        showToast('WEBP UNSUPPORTED ON PLATFORM \u00B7 SAVED CLEAN 0-EXIF PNG', 'warn', 4200);
      } else {
        showToast(
          `SAVED ${result.extension.toUpperCase()} \u00B7 0-EXIF VERIFIED`,
          'verified',
          3200
        );
      }
    } catch (err) {
      showToast(
        `EXPORT BLOCKED: ${err instanceof Error ? err.message : 'VERIFICATION FAILED'}`,
        'error',
        4500
      );
    }
  }

  function handleFitViewport() {
    if (!sourceBitmap) return;
    syncCanvasResolution(canvas, viewport, window.devicePixelRatio || 1);
    fitImageToViewport(viewport, state.imageWidth, state.imageHeight);
    requestRender();
  }

  function handleZoom100() {
    if (!sourceBitmap) return;
    syncCanvasResolution(canvas, viewport, window.devicePixelRatio || 1);
    setZoomAtPoint(viewport, 1.0);
    requestRender();
  }

  // Wire canvas pointer & keyboard controller
  attachCanvasInteractions({
    canvas,
    hasImage: () => Boolean(sourceBitmap),
    getState: () => state,
    setState: updateState,
    getViewport: () => viewport,
    onViewportChange: requestRender,
    onDraftChange: updateDraft,
    onFitViewport: handleFitViewport,
    onCopyPng: handleCopyCleanPng,
    onSave: handleSaveCleanFile
  });

  // Wire toolbar buttons
  for (let i = 0; i < toolButtons.length; i += 1) {
    const btn = toolButtons[i];
    btn.addEventListener('click', () => {
      const tool = btn.dataset.toolBtn;
      updateState(setActiveTool(state, tool, { clearSelection: true }));
      if (sourceBitmap) canvas.focus({ preventScroll: true });
    });
  }

  btnUndo.addEventListener('click', () => updateState(undo(state)));
  btnRedo.addEventListener('click', () => updateState(redo(state)));
  btnDelete.addEventListener('click', () => updateState(deleteSelectedRegion(state)));
  btnZoomFit.addEventListener('click', handleFitViewport);
  btnZoom100.addEventListener('click', handleZoom100);
  btnCopyPng.addEventListener('click', handleCopyCleanPng);
  btnSave.addEventListener('click', handleSaveCleanFile);
  btnReset.addEventListener('click', resetWorkbench);

  btnUpgradeBlackout.addEventListener('click', () => {
    updateState(upgradeFlaggedBlursToBlackout(state));
  });

  async function triggerSampleLoad() {
    const sampleFile = await generateSyntheticSampleFile();
    await loadBlobIntoWorkbench(sampleFile, 'SAMPLE');
  }

  btnLoadSample.addEventListener('click', triggerSampleLoad);
  btnEmptySample.addEventListener('click', (event) => {
    event.stopPropagation();
    triggerSampleLoad();
  });

  function openFilePicker(event) {
    if (event) event.stopPropagation();
    fileInput.value = '';
    fileInput.click();
  }

  btnBrowseFile.addEventListener('click', openFilePicker);
  btnOpenToolbar.addEventListener('click', openFilePicker);

  dropCard.addEventListener('click', (event) => {
    if (event.target === btnEmptySample || event.target === btnBrowseFile) return;
    openFilePicker();
  });

  dropCard.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      if (event.target === dropCard) {
        event.preventDefault();
        openFilePicker();
      }
    }
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) {
      loadBlobIntoWorkbench(file, 'FILE');
    }
  });

  // Global clipboard paste (⌘V / Ctrl+V)
  window.addEventListener('paste', (event) => {
    const imageFile = extractImageFromDataTransfer(event.clipboardData);
    if (imageFile) {
      event.preventDefault();
      loadBlobIntoWorkbench(imageFile, 'CLIPBOARD');
    }
  });

  // Global drag & drop
  window.addEventListener('dragenter', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) {
      event.preventDefault();
      dragCounter += 1;
      appEl.dataset.dragover = 'true';
    }
  });

  window.addEventListener('dragover', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      appEl.dataset.dragover = 'true';
    }
  });

  window.addEventListener('dragleave', (event) => {
    if (dragCounter > 0) {
      dragCounter -= 1;
    }
    if (dragCounter === 0 || event.relatedTarget === null) {
      dragCounter = 0;
      appEl.dataset.dragover = 'false';
    }
  });

  window.addEventListener('drop', (event) => {
    event.preventDefault();
    dragCounter = 0;
    appEl.dataset.dragover = 'false';
    const imageFile = extractImageFromDataTransfer(event.dataTransfer);
    if (imageFile) {
      loadBlobIntoWorkbench(imageFile, 'DROP');
    }
  });

  // Responsive HiDPI canvas resize handling
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      if (sourceBitmap) {
        requestRender();
      }
    });
    observer.observe(canvasStageEl);
  } else {
    window.addEventListener('resize', () => {
      if (sourceBitmap) requestRender();
    });
  }

  probePlatformWebpEncodeSupport();
  syncToolbarAndTelemetry();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initWorkbench);
  } else {
    initWorkbench();
  }
}
