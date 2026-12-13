// Builds the safe, allowlisted public publish directory (`dist/`) for Netlify.
// Copies only storefront/admin web assets plus vendored browser bundles for
// Excel (xlsx) and ZIP (fflate) bulk catalog import.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

export const PUBLIC_FILES = Object.freeze([
  'index.html',
  'admin.html',
  'favicon.svg',
  'manifest.webmanifest',
  'sw.js',
  'og.png',
  'firebase-applet-config.json',
  'data/seed.js',
]);

export const PUBLIC_DIRS = Object.freeze([
  'css',
  'js',
  'fonts',
  'img',
  'video',
]);

export const VENDOR_BUNDLES = Object.freeze([
  ['node_modules/xlsx/dist/xlsx.full.min.js', 'js/vendor/xlsx.full.min.js'],
  ['node_modules/fflate/esm/browser.js', 'js/vendor/fflate.browser.js'],
]);

const FORBIDDEN_IN_DIST = Object.freeze([
  'server.js',
  '_worker.js',
  'tab-site.json',
  'package.json',
  'package-lock.json',
  'bun.lock',
  '.env',
  '.env.example',
  'firestore.rules',
  'storage.rules',
  'firebase-blueprint.json',
  'firebase.json',
  'netlify.toml',
  'eslint.config.mjs',
  'security_spec.md',
  'metadata.json',
  'README.md',
  'data/products.json',
  'lib',
  'netlify',
  'tests',
  'scripts',
]);

async function copyDirSafe(srcDir, dstDir) {
  await fs.mkdir(dstDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirSafe(src, dst);
    } else if (entry.isFile()) {
      await fs.copyFile(src, dst);
    }
  }
}

export async function buildPublicDist() {
  await fs.rm(DIST, { recursive: true, force: true });
  await fs.mkdir(DIST, { recursive: true });

  for (const relFile of PUBLIC_FILES) {
    const src = path.join(ROOT, relFile);
    const dst = path.join(DIST, relFile);
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.copyFile(src, dst);
  }

  for (const relDir of PUBLIC_DIRS) {
    await copyDirSafe(path.join(ROOT, relDir), path.join(DIST, relDir));
  }

  for (const [srcRel, dstRel] of VENDOR_BUNDLES) {
    const src = path.join(ROOT, srcRel);
    const dst = path.join(DIST, dstRel);
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.copyFile(src, dst);
  }

  // Post-build verification: ensure zero private/server/config files exist in dist/
  for (const forbidden of FORBIDDEN_IN_DIST) {
    const p = path.join(DIST, forbidden);
    try {
      await fs.access(p);
      throw new Error(`Security build failure: forbidden path present in dist/: ${forbidden}`);
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }
  }

  return DIST;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildPublicDist()
    .then(() => console.log('Built safe public publish directory: dist/'))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
