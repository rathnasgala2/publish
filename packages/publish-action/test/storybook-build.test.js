/**
 * A site whose lock names the Storybook theme builds end to end through the
 * toolchain: the home page is the library, an article is the book, the reader
 * scripts, stylesheet and fonts are in the output and in the artifact
 * manifest, and a site on any other theme links none of them. A Storybook lock
 * whose renderer is older than 4.32.0 (the first that draws the `reader`
 * composition) is refused before any build.
 *
 * Resolution mirrors the sandbox: `WORKSPACE_ROOT` points at the installed
 * `@rathnasgala2` packages before any module that reads it is imported.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import './stub-sharing-fetch.js';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures/minimal-repository');
process.env.WORKSPACE_ROOT ??= path.resolve(HERE, '../../../..');

const { findThemeCatalogEntry } = await import('../src/theme-catalog.js');
const { ACTIVE_DIGEST_PROFILES } =
  await import('@rathnasgala2/schemas/digest-profiles');
const LOCK_DIGEST_PROFILE = /** @type {any} */ (ACTIVE_DIGEST_PROFILES.lock);
const { runBuild } = await import('../src/commands/build.js');

const STORYBOOK = '@rathnasgala2/theme-storybook';
const DEFAULT = '@rathnasgala2/theme-default';
const FONT_FILES = [
  'literata-latin-400-italic-v1.woff2',
  'literata-latin-400-normal-v1.woff2',
  'literata-latin-700-italic-v1.woff2',
  'literata-latin-700-normal-v1.woff2',
  'literata-latin-ext-400-italic-v1.woff2',
  'literata-latin-ext-400-normal-v1.woff2',
  'literata-latin-ext-700-italic-v1.woff2',
  'literata-latin-ext-700-normal-v1.woff2',
].map((name) => `assets/fonts/${name}`);

/**
 * @param {string} themePackage the theme lock and appearance both select
 * @param {string} templateVersion the renderer version the lock names
 * @returns {Promise<{dir: string, cleanup: () => Promise<void>}>} a fixture copy
 */
async function site(themePackage, templateVersion) {
  const dir = await mkdtemp(path.join(tmpdir(), 'gala-storybook-'));
  await cp(FIXTURE, dir, { recursive: true });
  const lockFile = path.join(dir, 'gala.lock.json');
  const lock = JSON.parse(await readFile(lockFile, 'utf8'));
  lock.theme = { ...findThemeCatalogEntry(themePackage) };
  lock.template.version = templateVersion;
  lock.lockDigest = LOCK_DIGEST_PROFILE.digest(lock);
  await writeFile(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  const appearanceFile = path.join(dir, 'gala/appearance.json');
  const appearance = JSON.parse(await readFile(appearanceFile, 'utf8'));
  appearance.theme = `${themePackage}@^4.0.0`;
  await writeFile(appearanceFile, `${JSON.stringify(appearance, null, 2)}\n`);
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * @param {string} dir the repository
 * @param {(built: {output: string, manifest: any}) => Promise<void>} check assertions
 * @returns {Promise<void>} resolves after the build and the checks
 */
async function buildAndCheck(dir, check) {
  const out = await mkdtemp(path.join(tmpdir(), 'gala-storybook-out-'));
  try {
    const result = await runBuild({
      repositoryDirectory: dir,
      outputDirectory: path.join(out, 'output'),
      workDirectory: path.join(out, 'work'),
    });
    assert.equal(result.resultCode, 'SUCCESS', JSON.stringify(result.findings));
    const output = /** @type {string} */ (result.outputDirectory);
    const manifest = JSON.parse(
      await readFile(path.join(out, 'work/artifact-manifest.json'), 'utf8'),
    );
    await check({ output, manifest });
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

test('a Storybook site builds the library home, the book article, the reader assets and the fonts, all listed in the manifest', async () => {
  const { dir, cleanup } = await site(STORYBOOK, '4.32.0');
  try {
    await buildAndCheck(dir, async ({ output, manifest }) => {
      const home = await readFile(path.join(output, 'index.html'), 'utf8');
      assert.match(home, /data-gala-profile="reader"/u);
      assert.match(home, /data-gala-home-layout="library"/u);
      assert.match(home, /<[a-z]+ [^>]*\bdata-gala-library\b/u);
      assert.match(home, /class="[^"]*\bg-library\b/u);
      assert.match(home, /<script src="\/assets\/gala-library-v1\.js" defer/u);
      assert.match(home, /href="\/assets\/gala-reader-v1\.css"/u);
      assert.doesNotMatch(home, /gala-reader-v1\.js/u);

      const article = await readFile(
        path.join(output, 'hello-world/index.html'),
        'utf8',
      );
      assert.match(article, /data-gala-article-layout="book"/u);
      assert.match(
        article,
        /<script src="\/assets\/gala-reader-v1\.js" defer/u,
      );
      assert.match(article, /href="\/assets\/gala-reader-v1\.css"/u);
      assert.doesNotMatch(article, /gala-library-v1\.js/u);

      const listed = new Map(
        manifest.assets.map((/** @type {any} */ asset) => [asset.path, asset]),
      );
      for (const asset of [
        'assets/gala-library-v1.js',
        'assets/gala-reader-v1.js',
        'assets/gala-reader-v1.css',
        ...FONT_FILES,
      ]) {
        const entry = /** @type {any} */ (listed.get(asset));
        assert.ok(entry, `${asset} is listed in the manifest`);
        const bytes = await readFile(path.join(output, asset));
        assert.ok(bytes.length > 0, `${asset} is not empty`);
        assert.equal(Number(entry.byteLength), bytes.length, asset);
        assert.equal(
          entry.sha256,
          `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
          asset,
        );
      }
      for (const font of FONT_FILES) {
        assert.equal(listed.get(font).mediaType, 'font/woff2');
      }
      // The reader stylesheet names the same font files it ships beside.
      const css = await readFile(
        path.join(output, 'assets/gala-reader-v1.css'),
        'utf8',
      );
      assert.ok(css.includes('literata-latin-400-normal-v1.woff2'));
      // The built-for composition is recorded: this theme, this renderer.
      assert.equal(manifest.composition.theme.package, STORYBOOK);
      assert.equal(manifest.composition.template.version, '4.32.0');
      assert.ok(
        (await stat(path.join(output, 'assets/theme/tokens.css'))).size,
      );
    });
  } finally {
    await cleanup();
  }
});

test('a site on another theme links no library or reader asset and ships none of them', async () => {
  const { dir, cleanup } = await site(DEFAULT, '4.32.0');
  try {
    await buildAndCheck(dir, async ({ output, manifest }) => {
      for (const page of ['index.html', 'hello-world/index.html']) {
        const html = await readFile(path.join(output, page), 'utf8');
        assert.doesNotMatch(
          html,
          /gala-library-v1|gala-reader-v1|data-gala-library|data-gala-profile="reader"|data-gala-article-layout="book"/u,
          page,
        );
      }
      const paths = manifest.assets.map((/** @type {any} */ a) => a.path);
      for (const asset of [
        'assets/gala-library-v1.js',
        'assets/gala-reader-v1.js',
        'assets/gala-reader-v1.css',
      ]) {
        assert.ok(!paths.includes(asset), `${asset} is not in the manifest`);
      }
    });
  } finally {
    await cleanup();
  }
});

test('a Storybook lock that names a renderer older than 4.32.0 is refused before any build, with the floor in the diagnostic', async () => {
  const { dir, cleanup } = await site(STORYBOOK, '4.31.0');
  const out = await mkdtemp(path.join(tmpdir(), 'gala-storybook-out-'));
  try {
    const result = await runBuild({
      repositoryDirectory: dir,
      outputDirectory: path.join(out, 'output'),
      workDirectory: path.join(out, 'work'),
    });
    assert.notEqual(result.resultCode, 'SUCCESS');
    const finding = /** @type {any} */ (result.findings[0]);
    assert.equal(finding.code, 'LOCK_THEME_TEMPLATE_TOO_OLD');
    assert.match(finding.detail, /theme-storybook needs template 4\.32\.0/u);
    assert.match(finding.detail, /renderer is 4\.31\.0/u);
    await assert.rejects(stat(path.join(out, 'output/index.html')));
  } finally {
    await cleanup();
    await rm(out, { recursive: true, force: true });
  }
});
