import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = process.env.BLUR_PROJECT_ROOT
  ? path.resolve(process.env.BLUR_PROJECT_ROOT)
  : path.resolve(__dirname, '..');

function collectJsFiles(dir, baseDir = dir, results = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(fullPath, baseDir, results);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push({
        sourcePath: fullPath,
        relativePath: path.relative(baseDir, fullPath)
      });
    }
  }
  return results;
}

function removeExistingJsFiles(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      removeExistingJsFiles(fullPath);
      if (fs.readdirSync(fullPath).length === 0) {
        fs.rmdirSync(fullPath);
      }
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      fs.unlinkSync(fullPath);
    }
  }
}

/**
 * Sync @codin-gg/exif .js sources into src/vendor/exif/ when available.
 * Checks node_modules/@codin-gg/exif/src/index.js first, then ../exif/src/index.js.
 */
export function syncExifVendor({
  projectRoot = DEFAULT_PROJECT_ROOT,
  candidates = [
    path.resolve(projectRoot, 'node_modules/@codin-gg/exif/src/index.js'),
    path.resolve(projectRoot, '../exif/src/index.js')
  ],
  quiet = false
} = {}) {
  const vendorDir = path.resolve(projectRoot, 'src/vendor/exif');

  for (const indexCandidate of candidates) {
    if (fs.existsSync(indexCandidate) && fs.statSync(indexCandidate).isFile()) {
      const sourceDir = path.dirname(indexCandidate);
      const jsFiles = collectJsFiles(sourceDir);
      if (jsFiles.length === 0) {
        continue;
      }

      fs.mkdirSync(vendorDir, { recursive: true });
      removeExistingJsFiles(vendorDir);

      for (const file of jsFiles) {
        const destPath = path.join(vendorDir, file.relativePath);
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.copyFileSync(file.sourcePath, destPath);
      }

      if (!quiet) {
        console.log(
          `[sync:exif] Copied ${jsFiles.length} .js file(s) from ${sourceDir} -> ${vendorDir}`
        );
      }

      return {
        synced: true,
        retainedShim: false,
        sourceDir,
        vendorDir,
        copiedFiles: jsFiles.map((f) => f.relativePath)
      };
    }
  }

  if (!quiet) {
    console.log('[sync:exif] Upstream @codin-gg/exif not found; retaining contract shim.');
  }

  return {
    synced: false,
    retainedShim: true,
    sourceDir: null,
    vendorDir,
    copiedFiles: []
  };
}

const isCli =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCli) {
  syncExifVendor();
  process.exit(0);
}
