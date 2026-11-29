import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syncExifVendor } from '../scripts/sync-exif.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('../scripts/sync-exif.mjs', import.meta.url));

function makeSandboxWorkspace() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'blur-sync-exif-'));
  const projectRoot = path.join(base, 'blur.codin.gg');
  const vendorDir = path.join(projectRoot, 'src/vendor/exif');
  fs.mkdirSync(vendorDir, { recursive: true });
  fs.writeFileSync(path.join(vendorDir, 'index.js'), '// contract-shim\nexport const shim = true;\n');
  return { base, projectRoot, vendorDir };
}

test('syncExifVendor retains contract shim and exits cleanly when upstream is absent', () => {
  const { base, projectRoot, vendorDir } = makeSandboxWorkspace();
  try {
    const result = syncExifVendor({ projectRoot, quiet: true });
    assert.equal(result.synced, false);
    assert.equal(result.retainedShim, true);
    const content = fs.readFileSync(path.join(vendorDir, 'index.js'), 'utf8');
    assert.match(content, /contract-shim/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('syncExifVendor copies all .js files from ../exif/src when node_modules is absent', () => {
  const { base, projectRoot, vendorDir } = makeSandboxWorkspace();
  try {
    const siblingSrc = path.join(base, 'exif/src');
    fs.mkdirSync(path.join(siblingSrc, 'formats'), { recursive: true });
    fs.writeFileSync(path.join(siblingSrc, 'index.js'), 'export { png } from "./formats/png.js";\n');
    fs.writeFileSync(path.join(siblingSrc, 'formats/png.js'), 'export const png = 1;\n');
    fs.writeFileSync(path.join(siblingSrc, 'README.md'), '# ignored non-js\n');

    const result = syncExifVendor({ projectRoot, quiet: true });
    assert.equal(result.synced, true);
    assert.equal(result.retainedShim, false);
    assert.ok(fs.existsSync(path.join(vendorDir, 'index.js')));
    assert.ok(fs.existsSync(path.join(vendorDir, 'formats/png.js')));
    assert.equal(fs.existsSync(path.join(vendorDir, 'README.md')), false);
    assert.match(fs.readFileSync(path.join(vendorDir, 'index.js'), 'utf8'), /formats\/png\.js/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('syncExifVendor prioritizes node_modules/@codin-gg/exif/src/index.js over ../exif/src/index.js', () => {
  const { base, projectRoot, vendorDir } = makeSandboxWorkspace();
  try {
    const siblingSrc = path.join(base, 'exif/src');
    fs.mkdirSync(siblingSrc, { recursive: true });
    fs.writeFileSync(path.join(siblingSrc, 'index.js'), 'export const source = "sibling";\n');

    const nmSrc = path.join(projectRoot, 'node_modules/@codin-gg/exif/src');
    fs.mkdirSync(nmSrc, { recursive: true });
    fs.writeFileSync(path.join(nmSrc, 'index.js'), 'export const source = "node_modules";\n');

    const result = syncExifVendor({ projectRoot, quiet: true });
    assert.equal(result.synced, true);
    assert.match(fs.readFileSync(path.join(vendorDir, 'index.js'), 'utf8'), /node_modules/);

    // Verify direct CLI invocation exits 0 in an isolated directory without upstream
    const isolated = makeSandboxWorkspace();
    try {
      const cli = spawnSync(process.execPath, [SCRIPT_PATH], {
        cwd: isolated.projectRoot,
        env: { ...process.env, BLUR_PROJECT_ROOT: isolated.projectRoot },
        encoding: 'utf8'
      });
      assert.equal(cli.status, 0);
      assert.match(cli.stdout, /retaining contract shim/);
    } finally {
      fs.rmSync(isolated.base, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
