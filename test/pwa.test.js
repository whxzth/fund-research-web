import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function readProjectFile(relativePath) {
  return readFile(path.join(projectRoot, relativePath), 'utf8');
}

test('PWA shell keeps service-worker registration outside inline CSP scripts', async () => {
  const index = await readProjectFile('index.html');
  const main = await readProjectFile('src/main.jsx');
  assert.doesNotMatch(index, /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i);
  assert.match(index, /<script\s+type="module"\s+src="\/src\/main\.jsx"\s*><\/script>/i);
  assert.match(main, /registerServiceWorker/);
});

test('manifest declares installable icons and a scoped app shell', async () => {
  const manifest = JSON.parse(await readProjectFile('public/manifest.webmanifest'));
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    assert.match(icon.src, /^\/icons\/fund-research-\d+\.(?:png|svg)$/);
    assert.match(icon.sizes, /^\d+x\d+$/);
    if (icon.type === 'image/png') {
      const pngBody = await readFile(path.join(projectRoot, `public${icon.src}`));
      assert.equal(pngBody.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    } else {
      assert.equal(icon.type, 'image/svg+xml');
      const iconBody = await readProjectFile(`public${icon.src}`);
      assert.match(iconBody, /^<svg\b/);
    }
  }
});

test('service worker limits app-shell fallback to navigations', async () => {
  const sw = await readProjectFile('public/sw.js');
  assert.match(sw, /request\.mode === 'navigate'/);
  assert.match(sw, /caches\.match\('\/index\.html'\)/);
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(sw, /Hashed JS\/CSS and other static assets must never receive an HTML fallback/);
  assert.doesNotMatch(sw, /catch\(\(\)\s*=>\s*caches\.match\(request\)\.then\(\(cached\)\s*=>\s*cached\s*\|\|\s*caches\.match\('\/'\)\)\)/);
});