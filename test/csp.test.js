import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('index.html enforces strict air-gapped CSP meta tag, status link, and zero inline styles', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  const expectedCsp =
    "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; manifest-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

  assert.ok(
    html.includes(`content="${expectedCsp}"`),
    'index.html must contain the exact strict air-gapped Content-Security-Policy'
  );
  assert.ok(
    html.includes('<link rel="status" href="https://status.codin.gg">'),
    'index.html must declare <link rel="status" href="https://status.codin.gg">'
  );

  // Zero <style> blocks or style="..." inline attributes
  assert.equal(/<style\b/i.test(html), false, 'index.html must not contain inline <style> tags');
  assert.equal(/\sstyle\s*=/i.test(html), false, 'index.html must not contain inline style="..." attributes');
});

test('all src/ modules avoid fetch(), network APIs, and inline CSSOM element.style mutations', () => {
  const srcFiles = walkJsFiles(path.join(ROOT, 'src'));
  assert.ok(srcFiles.length >= 7);

  for (const file of srcFiles) {
    const rel = path.relative(ROOT, file);
    const code = stripJsComments(fs.readFileSync(file, 'utf8'));

    assert.equal(
      /\bfetch\s*\(/.test(code),
      false,
      `${rel} must never call fetch() under connect-src 'none'`
    );
    assert.equal(
      /\b(XMLHttpRequest|WebSocket|EventSource)\b/.test(code),
      false,
      `${rel} must not use network transport constructors`
    );
    assert.equal(
      /\.style\s*(\.|\[|=)/.test(code),
      false,
      `${rel} must never mutate element.style.* under strict style-src 'self'`
    );
    assert.equal(
      /setAttribute\s*\(\s*['"`]style['"`]/i.test(code),
      false,
      `${rel} must never call setAttribute('style', ...)`
    );
    assert.equal(
      /@codin-gg\/exif/.test(code),
      false,
      `${rel} must import exif codec strictly from './vendor/exif/index.js'`
    );
  }
});

test('package.json maintains zero runtime dependencies for offline npm install compatibility', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, {});
  assert.equal(pkg.scripts['sync:exif'], 'node scripts/sync-exif.mjs');
});
