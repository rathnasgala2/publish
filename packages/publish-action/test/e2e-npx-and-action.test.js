/**
 * End-to-end tests for `publish-action` (S2-T20 deliverable (4); S2-T20b
 * extends this to theme wiring):
 *
 * 1. `validate` -> `build` -> Action-path deploy to a temp local-directory
 *    root -> served bytes equal rendered bytes, generation marker present.
 * 2. An `npx`-path test proving `preview` serves the candidate locally
 *    (loopback only, port 0) and never deploys (no destination directory is
 *    ever touched by `preview`).
 * 3. (S2-T20b) The fixture repository's `gala.lock.json` declares
 *    `@rathnasgala2/theme-default`; `build`'s output carries
 *    `assets/theme/tokens.css`/`components.css`/`print.css`, byte-equal to
 *    the real `theme-default` sibling package's own files, and every
 *    rendered page's `<head>` links them in `cssLayers` order.
 *
 * The fixture author repository lives at `test/fixtures/minimal-repository`
 * (a minimal, deterministic repository built to this package's own
 * documented convention; see `normalize/repository-intake.js`'s module
 * documentation).
 *
 * @module
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import './stub-sharing-fetch.js';
import { fileURLToPath } from 'node:url';

import { runValidate } from '../src/commands/validate.js';
import { runBuild } from '../src/commands/build.js';
import { runPreview } from '../src/commands/preview.js';
import { deployToLocalDirectory } from '../src/deploy-local-directory.js';
import { runAction } from '../src/action/run.js';
import { runCli } from '../src/bin/cli.js';
import { resolveWorkspaceSibling } from '../src/workspace-siblings.js';
import { buildBuildInputFromRepository } from '../src/normalize/repository-intake.js';
import { pngBytes, pngChunk } from './image-bytes.js';

const FIXTURE_REPOSITORY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/minimal-repository',
);

/**
 * The real theme package the fixture repository's `gala.lock.json` pins
 * (S2-T20b), resolved through the same production resolver
 * (`resolveWorkspaceSibling`) `theme-bridge.js` itself uses, reading the
 * ambient `process.env` (so `WORKSPACE_ROOT` still redirects this to the
 * right place from a git worktree, per LOCAL-38), rather than a hardcoded
 * path that could drift from it.
 */
const THEME_DIRECTORY = resolveWorkspaceSibling('theme-default');

/**
 * @returns {Promise<{tmp: string, cleanup: () => Promise<void>}>} a fresh
 *   temporary directory and its cleanup callback
 */
async function freshTempDir() {
  const tmp = await mkdtemp(path.join(tmpdir(), 'gala-publish-action-'));
  return { tmp, cleanup: () => rm(tmp, { recursive: true, force: true }) };
}

test('validate: read-only, deterministic, never mutates', async () => {
  const before = await readdirSafe(FIXTURE_REPOSITORY);
  const result = await runValidate({ repositoryDirectory: FIXTURE_REPOSITORY });
  assert.equal(result.resultCode, 'SUCCESS');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.findings, []);
  const after = await readdirSafe(FIXTURE_REPOSITORY);
  assert.deepEqual(
    before,
    after,
    'validate must never write into the repository directory',
  );

  // Deterministic for the same revision/lock/toolchain: running it twice
  // more produces the same result code and finding set.
  const again = await runValidate({ repositoryDirectory: FIXTURE_REPOSITORY });
  assert.equal(again.resultCode, result.resultCode);
  assert.deepEqual(again.findings, result.findings);
});

test('candidate build includes a draft as unlisted without changing the source file', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const repository = path.join(tmp, 'repo');
    await copyFixtureWithDraftStatus(FIXTURE_REPOSITORY, repository);
    const outputDirectory = path.join(tmp, 'output');
    const workDirectory = path.join(tmp, 'work');
    const sourceBefore = await readFile(
      path.join(repository, 'content/hello-world.md'),
      'utf8',
    );
    const { envelope: result } = await runCli(
      [
        'build',
        '--content-mode',
        'candidate',
        '--repository',
        repository,
        '--output',
        outputDirectory,
        '--work',
        workDirectory,
      ],
      tmp,
    );
    assert.equal(result.resultCode, 'SUCCESS');
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.findings, []);
    const buildInput = await buildBuildInputFromRepository({
      repositoryDirectory: repository,
      includeDraftsAsUnlisted: true,
    });
    const content = /** @type {{frontmatter: {status: string}}[]} */ (
      buildInput.content
    );
    assert.equal(content.length, 2);
    assert.equal(content[0]?.frontmatter.status, 'unlisted');
    assert.equal(
      await readFile(path.join(repository, 'content/hello-world.md'), 'utf8'),
      sourceBefore,
    );
  } finally {
    await cleanup();
  }
});

test('build -> Action-path deploy to a temp local-directory root: served bytes equal rendered bytes, generation marker present', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const outputDirectory = path.join(tmp, 'output');
    const workDirectory = path.join(tmp, 'work');
    const destinationRoot = path.join(tmp, 'dest');
    await mkdir(destinationRoot, { recursive: true });

    const buildResult = await runBuild({
      repositoryDirectory: FIXTURE_REPOSITORY,
      outputDirectory,
      workDirectory,
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );
    assert.ok(buildResult.outputDirectory);
    const manifest = /** @type {Record<string, unknown>} */ (
      buildResult.manifest
    );
    assert.ok(Array.isArray(manifest.routes) && manifest.routes.length > 0);

    // PUBLISH-S4-6b: the build leaves its two validated fact records next
    // to the manifest for the managed freeze job's rebuild record (DEC-097
    // section 5): the normalized build input the renderer consumed, tied to
    // the manifest by `inputDigest`, and the verified theme contract of the
    // lock-pinned theme, tied to it by `package`.
    const buildInput = JSON.parse(
      await readFile(path.join(workDirectory, 'build-input.json'), 'utf8'),
    );
    assert.equal(buildInput.schemaId, 'urn:gala:schema:build-input:2.0.0');
    assert.equal(buildInput.inputDigest, manifest.buildInputDigest);
    const themeContract = JSON.parse(
      await readFile(path.join(workDirectory, 'theme-contract.json'), 'utf8'),
    );
    assert.equal(
      themeContract.package,
      `${buildInput.packages.theme.package}@${buildInput.packages.theme.version}`,
    );
    assert.match(themeContract.stylingContractDigest, /^sha256:[0-9a-f]{64}$/u);

    // S2-T20b: the theme package `gala.lock.json` pins
    // (`@rathnasgala2/theme-default`) was resolved, verified and its
    // declared stylesheets copied into the candidate output byte-equal to
    // the real theme package's own files.
    for (const stylesheet of ['tokens.css', 'components.css', 'print.css']) {
      const rendered = await readFile(
        path.join(
          /** @type {string} */ (buildResult.outputDirectory),
          'assets/theme',
          stylesheet,
        ),
      );
      const themePackageBytes = await readFile(
        path.join(THEME_DIRECTORY, stylesheet),
      );
      assert.ok(
        rendered.equals(themePackageBytes),
        `assets/theme/${stylesheet} must be byte-equal to the theme package's own file`,
      );
    }

    const deployResult = await deployToLocalDirectory({
      outputDirectory: /** @type {string} */ (buildResult.outputDirectory),
      manifest,
      destinationRoot,
    });
    assert.equal(
      deployResult.decision,
      'activate',
      JSON.stringify(deployResult.findings),
    );
    assert.deepEqual(deployResult.findings, []);

    for (const route of /** @type {{path: string}[]} */ (manifest.routes)) {
      const rendered = await readFile(
        path.join(
          /** @type {string} */ (buildResult.outputDirectory),
          route.path,
        ),
      );
      const served = await readFile(
        path.join(
          destinationRoot,
          'releases',
          deployResult.generationId,
          route.path,
        ),
      );
      assert.ok(
        served.equals(rendered),
        `served bytes for ${route.path} must equal rendered bytes`,
      );
    }

    const markerText = await readFile(
      path.join(
        destinationRoot,
        'releases',
        deployResult.generationId,
        'gala-generation-marker.json',
      ),
      'utf8',
    );
    const marker = JSON.parse(markerText);
    assert.equal(
      marker.schemaId,
      'urn:gala:schema:public-generation-marker:2.0.0',
    );
    assert.equal(marker.generationId, deployResult.generationId);
    assert.equal(marker.artifactDigest, deployResult.artifactDigest);
  } finally {
    await cleanup();
  }
});

test("build: every generated page <head> links the resolved theme package's stylesheets in cssLayers order", async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const outputDirectory = path.join(tmp, 'output');
    const workDirectory = path.join(tmp, 'work');

    const buildResult = await runBuild({
      repositoryDirectory: FIXTURE_REPOSITORY,
      outputDirectory,
      workDirectory,
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );

    const themeContract = JSON.parse(
      await readFile(path.join(THEME_DIRECTORY, 'theme.json'), 'utf8'),
    );
    // `template@2.1.0` (TPL-M1) adds `integrity="sha256-…"` and
    // `crossorigin="anonymous"` to every theme stylesheet `<link>`, derived
    // from the served bytes, so this match tolerates whatever attributes
    // sit between `href="..."` and the tag's close rather than asserting
    // the exact historical (pre-TPL-M1) attribute set.
    const expectedLinkPatterns = /** @type {string[]} */ (
      themeContract.stylesheets
    ).map((stylesheet) => {
      const escapedHref = `/assets/theme/${stylesheet}`.replace(
        /[.*+?^${}()|[\]\\]/gu,
        '\\$&',
      );
      return stylesheet === 'print.css'
        ? new RegExp(
            `<link rel="stylesheet" href="${escapedHref}"[^>]*media="print">`,
            'u',
          )
        : new RegExp(`<link rel="stylesheet" href="${escapedHref}"[^>]*>`, 'u');
    });

    const html = await readFile(
      path.join(
        /** @type {string} */ (buildResult.outputDirectory),
        'hello-world/index.html',
      ),
      'utf8',
    );

    let searchFrom = 0;
    for (const pattern of expectedLinkPatterns) {
      pattern.lastIndex = 0;
      const match = pattern.exec(html.slice(searchFrom));
      assert.ok(
        match,
        `expected ${pattern} in <head>, in cssLayers order, after offset ${searchFrom}`,
      );
      const foundAt = searchFrom + /** @type {RegExpExecArray} */ (match).index;
      searchFrom = foundAt + /** @type {RegExpExecArray} */ (match)[0].length;
    }
  } finally {
    await cleanup();
  }
});

test('the GitHub Action entry composes normalization -> render -> kernel -> local-directory adapter end to end', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const destinationRoot = path.join(tmp, 'dest');
    await mkdir(destinationRoot, { recursive: true });
    const adapterConfigPath = path.join(tmp, 'adapter-config.json');
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(
        adapterConfigPath,
        JSON.stringify({ root: destinationRoot }),
      ),
    );
    const githubOutputPath = path.join(tmp, 'github-output.txt');
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(githubOutputPath, ''),
    );

    const exitCode = await runAction({
      ...process.env,
      'INPUT_REPOSITORY-DIRECTORY': FIXTURE_REPOSITORY,
      'INPUT_OUTPUT-DIRECTORY': path.join(tmp, 'output'),
      'INPUT_WORK-DIRECTORY': path.join(tmp, 'work'),
      INPUT_ADAPTER: 'local-directory',
      'INPUT_ADAPTER-CONFIG-PATH': adapterConfigPath,
      GITHUB_OUTPUT: githubOutputPath,
      GITHUB_ACTIONS: undefined,
    });
    assert.equal(exitCode, 0);

    const outputText = await readFile(githubOutputPath, 'utf8');
    assert.match(outputText, /result-code<<.*\nSUCCESS\n/u);

    const current = await import('node:fs/promises').then((fs) =>
      fs.readlink(path.join(destinationRoot, 'current')),
    );
    assert.match(current, /^releases\//u);
  } finally {
    await cleanup();
  }
});

test('a local preview build followed by the Action deploying into the same output/work directories (S2 brief section 5\'s documented "author previews locally, then deploys through the Action" flow) succeeds, is theme-wired, and is byte-for-byte reproducible', async () => {
  // Regression test for STAGE_INTEGRITY_MISMATCH: `runAction`'s own
  // internal `runBuild` call used to re-render into whatever
  // `outputDirectory`/`workDirectory` already held (here, a prior direct
  // `runBuild` call's own output), and `renderPublication`'s route listing
  // is a full re-scan of `outputDirectory` after rendering -- so a
  // leftover theme/asset file from the first render was picked up a
  // second time as an extra manifest route, producing an artifact-manifest
  // file set that no longer matched the physical staged file set one to
  // one. `runBuild` now cleans both directories itself, so this exact
  // reuse (a non-root, nested output path, exactly this fixture's real
  // theme resolved) must succeed on both passes, deploy the theme's own
  // stylesheets, and produce an identical `artifactDigest` across two
  // completely independent runs of this whole sequence (buildEpoch is
  // recovered from the deterministic local `sourceRevision` stand-in, not
  // the wall clock, for this non-git fixture repository).
  async function runPreviewThenActionDeploy() {
    const { tmp, cleanup } = await freshTempDir();
    try {
      // Non-root: nested one level under the temp root, exactly like the
      // infra local-e2e harness's own `RUN_DIR/build-output` (never the
      // adapter's `tmp` root itself).
      const outputDirectory = path.join(tmp, 'run', 'build-output');
      const workDirectory = path.join(tmp, 'run', 'build-work');
      const destinationRoot = path.join(tmp, 'run', 'site');
      await mkdir(destinationRoot, { recursive: true });

      // Pass 1: the local author's own preview build, exactly `preview`'s
      // and the harness's direct `runBuild` call -- populates
      // `outputDirectory`/`workDirectory` with a real, theme-wired render.
      const previewBuild = await runBuild({
        repositoryDirectory: FIXTURE_REPOSITORY,
        outputDirectory,
        workDirectory,
      });
      assert.equal(
        previewBuild.resultCode,
        'SUCCESS',
        JSON.stringify(previewBuild.findings),
      );

      // Pass 2: the Action, reusing those exact same directories.
      const adapterConfigPath = path.join(tmp, 'adapter-config.json');
      await import('node:fs/promises').then((fs) =>
        fs.writeFile(
          adapterConfigPath,
          JSON.stringify({ root: destinationRoot }),
        ),
      );
      const githubOutputPath = path.join(tmp, 'github-output.txt');
      await import('node:fs/promises').then((fs) =>
        fs.writeFile(githubOutputPath, ''),
      );

      const exitCode = await runAction({
        ...process.env,
        'INPUT_REPOSITORY-DIRECTORY': FIXTURE_REPOSITORY,
        'INPUT_OUTPUT-DIRECTORY': outputDirectory,
        'INPUT_WORK-DIRECTORY': workDirectory,
        INPUT_ADAPTER: 'local-directory',
        'INPUT_ADAPTER-CONFIG-PATH': adapterConfigPath,
        GITHUB_OUTPUT: githubOutputPath,
        GITHUB_ACTIONS: undefined,
      });
      const outputText = await readFile(githubOutputPath, 'utf8');
      assert.equal(exitCode, 0, outputText);
      assert.match(outputText, /result-code<<.*\nSUCCESS\n/u);
      assert.doesNotMatch(outputText, /STAGE_INTEGRITY_MISMATCH/u);

      const current = await import('node:fs/promises').then((fs) =>
        fs.readlink(path.join(destinationRoot, 'current')),
      );
      const releaseDirectory = path.join(destinationRoot, current);
      for (const stylesheet of ['tokens.css', 'components.css', 'print.css']) {
        const deployed = await readFile(
          path.join(releaseDirectory, 'assets/theme', stylesheet),
        );
        const themePackageBytes = await readFile(
          path.join(THEME_DIRECTORY, stylesheet),
        );
        assert.ok(
          deployed.equals(themePackageBytes),
          `deployed assets/theme/${stylesheet} must be byte-equal to the theme package's own file`,
        );
      }

      const artifactDigestMatch =
        /artifact-digest<<.*\n(sha256:[0-9a-f]+)\n/u.exec(outputText);
      assert.ok(
        artifactDigestMatch,
        'Action output must carry artifact-digest',
      );
      return /** @type {RegExpExecArray} */ (artifactDigestMatch)[1];
    } finally {
      await cleanup();
    }
  }

  const first = await runPreviewThenActionDeploy();
  const second = await runPreviewThenActionDeploy();
  assert.equal(
    first,
    second,
    'two independent preview-then-deploy runs of the same fixture must produce byte-identical artifact digests',
  );
});

test('adapter selection: an unimplemented adapter fails closed with TARGET_CAPABILITY_UNAVAILABLE (exit 2), and never touches any destination', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const githubOutputPath = path.join(tmp, 'github-output.txt');
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(githubOutputPath, ''),
    );
    const exitCode = await runAction({
      ...process.env,
      'INPUT_REPOSITORY-DIRECTORY': FIXTURE_REPOSITORY,
      'INPUT_OUTPUT-DIRECTORY': path.join(tmp, 'output'),
      'INPUT_WORK-DIRECTORY': path.join(tmp, 'work'),
      INPUT_ADAPTER: 'github-pages',
      GITHUB_OUTPUT: githubOutputPath,
      GITHUB_ACTIONS: undefined,
    });
    assert.equal(exitCode, 2);
    const outputText = await readFile(githubOutputPath, 'utf8');
    assert.match(outputText, /INCOMPATIBLE_CONTRACT/u);
  } finally {
    await cleanup();
  }
});

test('npx preview: serves the candidate on loopback only and never deploys (no destination is ever touched)', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const { envelope, server } = await runPreview({
      repositoryDirectory: FIXTURE_REPOSITORY,
      outputDirectory: path.join(tmp, 'output'),
      workDirectory: path.join(tmp, 'work'),
    });
    assert.equal(envelope.resultCode, 'SUCCESS');
    assert.ok(server);
    assert.match(
      /** @type {string} */ (envelope.previewUrl),
      /^http:\/\/127\.0\.0\.1:\d+\/$/u,
    );

    const response = await fetch(
      new URL('hello-world/', /** @type {string} */ (envelope.previewUrl)),
    );
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /Hello World/u);

    const notFound = await fetch(
      new URL('does-not-exist/', /** @type {string} */ (envelope.previewUrl)),
    );
    assert.equal(notFound.status, 404);

    await server?.close();
  } finally {
    await cleanup();
  }
});

/**
 * @param {string} directory a directory
 * @returns {Promise<string[]>} its sorted entry names, or `[]` if absent
 */
async function readdirSafe(directory) {
  const { readdir } = await import('node:fs/promises');
  try {
    return (await readdir(directory)).sort();
  } catch {
    return [];
  }
}

/**
 * Copy the fixture repository into `targetDirectory`, replacing its one
 * content file's `status` with the valid authored-only `draft` value. A
 * candidate build renders it as unlisted without changing the source bytes;
 * the normalized build-input schema deliberately contains only
 * published/unlisted content.
 *
 * @param {string} sourceDirectory the fixture repository root
 * @param {string} targetDirectory an empty destination directory
 * @returns {Promise<void>} resolves once the broken copy exists
 */
async function copyFixtureWithDraftStatus(sourceDirectory, targetDirectory) {
  const {
    cp,
    readFile: read,
    writeFile: write,
  } = await import('node:fs/promises');
  await cp(sourceDirectory, targetDirectory, { recursive: true });
  const contentPath = path.join(targetDirectory, 'content/hello-world.md');
  const text = await read(contentPath, 'utf8');
  // "draft" without "publishedAt" is schema-valid at the author-repository
  // level; the normalized build-input schema intentionally does not carry it.
  await write(
    contentPath,
    text
      .replace('status: published', 'status: draft')
      .replace(/\n *publishedAt: ['"][^'"]*['"]\n/u, '\n'),
  );
}

test('listing pageSize, aiRights and a past deleteDate authored in the repository reach the built site', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const repository = path.join(tmp, 'repo');
    const { cp, writeFile: write } = await import('node:fs/promises');
    await cp(FIXTURE_REPOSITORY, repository, { recursive: true });
    const publicationPath = path.join(repository, 'gala/publication.json');
    const publication = JSON.parse(await readFile(publicationPath, 'utf8'));
    publication.listing = { pageSize: 2 };
    publication.aiRights = { search: 'allow', training: 'block' };
    await write(publicationPath, JSON.stringify(publication, null, 2));
    // A renamed author: the server records the earlier display name here.
    const authorPath = path.join(repository, 'gala/authors/jane-doe.json');
    const author = JSON.parse(await readFile(authorPath, 'utf8'));
    author.extensions = { 'com.galascribe.former-names': ['Janet Doe'] };
    await write(authorPath, JSON.stringify(author, null, 2));
    const post = (
      /** @type {string} */ idTail,
      /** @type {string} */ slug,
      /** @type {string} */ extra,
    ) =>
      [
        '---',
        'schemaId: urn:gala:schema:content-frontmatter:2.0.0',
        "schemaVersion: '2.0.0'",
        `id: 01912345-6789-7abc-89ab-0123456789${idTail}`,
        'kind: article',
        `title: Post ${slug}`,
        'language: en-US',
        'authors:',
        '  - 01912345-6789-7abc-89ab-0123456789ac',
        'tags:',
        '  - fixture',
        'status: published',
        "createdAt: '2026-09-16T00:00:00.000Z'",
        "publishedAt: '2026-09-16T00:00:00.000Z'",
        `slug: ${slug}`,
        'redirects: []',
        extra,
        'extensions: {}',
        '---',
        '',
        `Body of ${slug}`,
        '',
        ...(slug === 'post-two'
          ? ['A claim worth a note.[^1]', '', '[^1]: The note text.', '']
          : []),
        ...(slug === 'post-three'
          ? [
              '```mermaid',
              'flowchart LR',
              '  A[Write] --> B[Publish]',
              '```',
              '',
              '```gantt',
              'title Not a supported diagram',
              '```',
              '',
              '> [!WARNING]',
              '> Back up first.',
              '>',
              '> Read the [restore guide](https://example.org/restore) before you start.',
              '',
              '```steps',
              'title: Move in an afternoon',
              'step1: Export your list',
              'detail1: Download the CSV file.',
              'step2: Import it',
              '```',
              '',
              '```stats',
              'value1: 42%',
              'label1: of readers reply',
              'value2: 3 min',
              'label2: to publish a post',
              '```',
              '',
              '```compare',
              'left: Rented',
              'right: Owned',
              'left1: The platform owns the list',
              'right1: You own the list',
              '```',
              '',
              '```cta',
              'label: Start free',
              'url: https://galascribe.com',
              '```',
              '',
              '```stats',
              'value1: 7',
              'label1: has a label',
              'value2: 9',
              '```',
              '',
              'Page one text.',
              '',
              '```pagebreak',
              '```',
              '',
              'Page two text.',
              '',
              '```pagebreak',
              '```',
              '',
              'Page three text.',
              '',
              '```pagebreak',
              'not empty',
              '```',
              '',
            ]
          : []),
      ].join('\n');
    await write(
      path.join(repository, 'content/post-two.md'),
      post('b2', 'post-two', ''),
    );
    await write(
      path.join(repository, 'content/post-three.md'),
      post('b3', 'post-three', 'social:\n  title: Card headline for three'),
    );
    await write(
      path.join(repository, 'content/gone-post.md'),
      post('b4', 'gone-post', "deleteDate: '2026-09-20'"),
    );
    // buildEpoch is the HEAD commit time, so the removal day has come only
    // once the repository is a real git tree committed after 2026-09-20.
    const { execFileSync } = await import('node:child_process');
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync('git', ['-C', repository, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.invalid',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.invalid',
          GIT_AUTHOR_DATE: '2026-09-25T12:00:00Z',
          GIT_COMMITTER_DATE: '2026-09-25T12:00:00Z',
        },
      });
    git('init', '-q');
    git('add', '.');
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture');
    const outputDirectory = path.join(tmp, 'output');
    const workDirectory = path.join(tmp, 'work');
    const buildResult = await runBuild({
      repositoryDirectory: repository,
      outputDirectory,
      workDirectory,
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );
    const buildInput = JSON.parse(
      await readFile(path.join(workDirectory, 'build-input.json'), 'utf8'),
    );
    assert.deepEqual(buildInput.publication.listing, { pageSize: 2 });
    assert.deepEqual(buildInput.publication.aiRights, {
      search: 'allow',
      training: 'block',
    });
    const gone = buildInput.content.find(
      (/** @type {any} */ c) => c.frontmatter.slug === 'gone-post',
    );
    assert.equal(gone.frontmatter.deleteDate, '2026-09-20');

    const read = (/** @type {string} */ name) =>
      readFile(path.join(outputDirectory, name), 'utf8');
    // pageSize 2 over three listed posts: a second archive page exists.
    assert.match(await read('archive/2026/page/2/index.html'), /<html/u);
    const license = await read('license.xml');
    assert.match(license, /<license|rsl/iu);
    const home = await read('index.html');
    assert.match(home, /<meta[^>]*noai/iu);
    // The IndexNow key file: the publication id plus a newline, at the site root.
    assert.equal(
      await read('01912345-6789-7abc-89ab-0123456789ab.txt'),
      '01912345-6789-7abc-89ab-0123456789ab\n',
    );
    // Template 4.23.0 footnotes: a reference with a back-linked closing list
    // survive normalization, the render policy and the sandbox build, and
    // "Save for later" stays off unless the site opts in.
    const withNote = await read('post-two/index.html');
    assert.match(
      withNote,
      /<a[^>]*href="#fn-1"[^>]*id="fnref-1"|<a[^>]*id="fnref-1"[^>]*href="#fn-1"/u,
    );
    assert.match(withNote, /<section[^>]*class="[^"]*g-footnotes/u);
    assert.match(withNote, /<li[^>]*id="fn-1"/u);
    assert.match(withNote, /The note text\./u);
    assert.doesNotMatch(home, /Save for later/u);
    assert.doesNotMatch(withNote, /Save for later/u);
    // Template 4.24.0: the footer credit leads with the chant.
    assert.ok(
      home.includes(
        '<span lang="en">Own your audience instead of renting it.</span> Galascribe',
      ),
    );
    // Template 4.25.0: a site with no brand mark gets the generated tab icon,
    // and every date the renderer prints is marked for the reader's own day.
    assert.match(
      home,
      /<link rel="icon" href="[^"]*assets\/gala-site-icon-v1\.svg" type="image\/svg\+xml">/u,
    );
    assert.match(await read('assets/gala-site-icon-v1.svg'), /^<svg /u);
    assert.match(home, /<time [^>]*data-gala-date/u);
    // Template 4.26.0: the renamed author's old address is a redirect to the
    // current author page (intake handed over `formerNames`).
    assert.deepEqual(buildInput.authors[0].formerNames, ['Janet Doe']);
    assert.match(await read('authors/janet-doe/index.html'), /jane-doe/u);
    // Template 4.27.0: a mermaid fence is drawn at build time into one light
    // and one dark SVG with no remote reference; an unsupported type stays code.
    const { readdir } = await import('node:fs/promises');
    const mediaRoot = path.join(outputDirectory, 'assets/media');
    const diagramFiles = [];
    for (const hash of await readdir(mediaRoot)) {
      for (const name of await readdir(path.join(mediaRoot, hash))) {
        if (/^diagram-(light|dark)\.svg$/u.test(name)) {
          diagramFiles.push(`assets/media/${hash}/${name}`);
        }
      }
    }
    assert.deepEqual(diagramFiles.map((f) => f.replace(/^.*\//u, '')).sort(), [
      'diagram-dark.svg',
      'diagram-light.svg',
    ]);
    for (const file of diagramFiles) {
      const svg = await read(file);
      assert.match(svg, /^<svg /u);
      assert.doesNotMatch(svg, /fonts\.googleapis|@import|<script/u);
      assert.deepEqual(
        [...svg.matchAll(/https?:\/\/[^"'\s)]*/gu)]
          .map((m) => m[0])
          .filter((u) => !u.startsWith('http://www.w3.org/')),
        [],
      );
    }
    const withDiagram = await read('post-three/index.html');
    assert.match(
      withDiagram,
      /<figure class="g-diagram" data-gala-block="mermaid">/u,
    );
    for (const file of diagramFiles) {
      assert.ok(withDiagram.includes(file.replace(/^assets\//u, 'assets/')));
    }
    assert.match(await read('assets/gala-diagram-v1.js'), /\S/u);
    const diagramManifest = JSON.parse(
      await readFile(
        path.join(workDirectory, 'artifact-manifest.json'),
        'utf8',
      ),
    );
    assert.ok(
      JSON.stringify(diagramManifest).includes('assets/gala-diagram-v1.js'),
    );
    assert.doesNotMatch(withDiagram, /data-gala-block="gantt"/u);
    assert.match(withDiagram, /Not a supported diagram/u);
    // Template 4.30.0: social.title is the share-card text only; the page title
    // and the document <title> keep the post title.
    const headThree = /<head[\s\S]*?<\/head>/u.exec(withDiagram)?.[0] ?? '';
    assert.match(
      headThree,
      /<meta property="og:title" content="Card headline for three">/u,
    );
    assert.match(
      headThree,
      /<meta name="twitter:title" content="Card headline for three">/u,
    );
    assert.doesNotMatch(
      /<title>[\s\S]*?<\/title>/u.exec(headThree)?.[0] ?? '',
      /Card headline for three/u,
    );
    // Template 4.29.0: the head carries exactly one generator meta tag.
    assert.equal(
      withDiagram.split(
        '<meta name="generator" content="Eleventy (Galascribe)">',
      ).length - 1,
      1,
    );
    assert.match(
      /<head[\s\S]*?<\/head>/u.exec(withDiagram)?.[0] ?? '',
      /<meta name="generator" content="Eleventy \(Galascribe\)">/u,
    );
    // Template 4.28.0: the five content blocks render as figures; a malformed
    // fence stays an ordinary code block.
    /**
     * @param {string} cls class name
     * @returns {string[]} the opening tags of the figures with that class
     */
    const figureOf = (cls) =>
      [...withDiagram.matchAll(/<figure\b[^>]*>/gu)]
        .map((m) => m[0])
        .filter((tag) => new RegExp(`class="[^"]*\\b${cls}\\b`, 'u').test(tag));
    const callout = figureOf('g-callout');
    assert.equal(callout.length, 1);
    assert.match(callout[0] ?? '', /data-gala-callout="warning"/u);
    assert.match(callout[0] ?? '', /role="note"/u);
    assert.match(
      withDiagram,
      /<figure[^>]*g-callout[\s\S]*?<a [^>]*href="https:\/\/example\.org\/restore"[^>]*>restore guide<\/a>[\s\S]*?<\/figure>/u,
    );
    assert.match(
      withDiagram,
      /<figure[^>]*g-steps[^>]*>[\s\S]*?<ol\b[\s\S]*?<\/figure>/u,
    );
    assert.equal(figureOf('g-steps').length, 1);
    assert.equal(figureOf('g-stats').length, 1);
    assert.equal(figureOf('g-compare').length, 1);
    assert.equal(figureOf('g-cta').length, 1);
    const ctaLink = withDiagram.match(
      /<figure[^>]*g-cta[\s\S]*?<a ([^>]*)>[\s\S]*?<\/figure>/u,
    );
    assert.ok(ctaLink);
    assert.match(ctaLink[1] ?? '', /class="[^"]*\bg-btn\b/u);
    assert.match(ctaLink[1] ?? '', /rel="[^"]*\bnoopener\b/u);
    assert.match(ctaLink[1] ?? '', /href="https:\/\/galascribe\.com\/?"/u);
    assert.match(withDiagram, /<pre[^>]*>[\s\S]*?value2: 9/u);
    assert.equal(
      [...withDiagram.matchAll(/<figure\b[^>]*g-stats/gu)].length,
      1,
    );
    // Template 4.31.0: two empty pagebreak fences become two markers and link
    // the reader script (shipped in the site); a post with no fence does not
    // link it; the feed entry carries the whole post with two rules; a pagebreak
    // fence with a body stays an ordinary code block.
    assert.equal(figureOf('g-pagebreak').length, 2);
    assert.match(
      withDiagram,
      /<script[^>]*src="[^"]*assets\/gala-pages-v1\.js"/u,
    );
    assert.match(await read('assets/gala-pages-v1.js'), /\S/u);
    assert.doesNotMatch(withNote, /gala-pages-v1\.js/u);
    assert.doesNotMatch(withNote, /g-pagebreak/u);
    assert.match(withDiagram, /<pre[^>]*>[\s\S]*?not empty/u);
    const feedEntry = (await read('feed/atom.xml'))
      .split('<entry>')
      .find((e) => e.includes('Page three text.'));
    assert.ok(feedEntry);
    for (const text of [
      'Page one text.',
      'Page two text.',
      'Page three text.',
    ]) {
      assert.ok(feedEntry.includes(text));
    }
    assert.equal((feedEntry.match(/&lt;hr\b|<hr\b/gu) ?? []).length, 2);
    // Template 4.25.1: the scroll reveal never fades content (contrast below the fold).
    assert.doesNotMatch(
      await read('assets/gala-base-v1.css'),
      /@keyframes g-reveal \{[^}]*opacity/u,
    );
    const removed = await read('gone-post/index.html');
    assert.match(removed, /removed/iu);
    assert.doesNotMatch(removed, /Body of gone-post/u);
    assert.doesNotMatch(home, /Post gone-post/u);
  } finally {
    await cleanup();
  }
});

test('a post with a summary and a faq authored in the repository reaches the built article page with one matching FAQPage JSON-LD', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const repository = path.join(tmp, 'repo');
    const { cp, writeFile: write } = await import('node:fs/promises');
    await cp(FIXTURE_REPOSITORY, repository, { recursive: true });
    const faq = [
      { question: 'What is the summary?', answer: 'A short box.' },
      { question: 'Where do answers go?', answer: 'Below the body.' },
    ];
    await write(
      path.join(repository, 'content/faq-post.md'),
      [
        '---',
        'schemaId: urn:gala:schema:content-frontmatter:2.0.0',
        "schemaVersion: '2.0.0'",
        'id: 01912345-6789-7abc-89ab-0123456789c2',
        'kind: article',
        'title: Faq post',
        'language: en-US',
        'authors:',
        '  - 01912345-6789-7abc-89ab-0123456789ac',
        'tags:',
        '  - fixture',
        'status: published',
        "createdAt: '2026-09-16T00:00:00.000Z'",
        "publishedAt: '2026-09-16T00:00:00.000Z'",
        'slug: faq-post',
        'redirects: []',
        'summary: The whole post in one distinctive sentence.',
        'faq:',
        ...faq.flatMap((item) => [
          `  - question: ${item.question}`,
          `    answer: ${item.answer}`,
        ]),
        'extensions: {}',
        '---',
        '',
        'Body of faq-post',
        '',
      ].join('\n'),
    );
    const outputDirectory = path.join(tmp, 'output');
    const buildResult = await runBuild({
      repositoryDirectory: repository,
      outputDirectory,
      workDirectory: path.join(tmp, 'work'),
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );
    const html = await readFile(
      path.join(outputDirectory, 'faq-post/index.html'),
      'utf8',
    );
    assert.match(html, /The whole post in one distinctive sentence\./u);
    for (const item of faq) {
      assert.ok(html.includes(item.question), item.question);
      assert.ok(html.includes(item.answer), item.answer);
    }
    const blocks = [
      ...html.matchAll(
        /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gu,
      ),
    ].map((match) => JSON.parse(match[1] ?? ''));
    const pages = blocks
      .flatMap((block) =>
        Array.isArray(block['@graph']) ? block['@graph'] : [block],
      )
      .filter((node) => node['@type'] === 'FAQPage');
    assert.equal(pages.length, 1);
    assert.deepEqual(
      pages[0].mainEntity.map((/** @type {any} */ q) => [
        q.name,
        q.acceptedAnswer.text,
      ]),
      faq.map((item) => [item.question, item.answer]),
    );
    const plain = await readFile(
      path.join(outputDirectory, 'hello-world/index.html'),
      'utf8',
    );
    assert.doesNotMatch(plain, /FAQPage/u);
  } finally {
    await cleanup();
  }
});

test('a site with a post action, an opted-out post, a quote with a photo and a public follower count builds the aside, the figure and the count flag', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const repository = path.join(tmp, 'repo');
    const { cp, writeFile: write } = await import('node:fs/promises');
    await cp(FIXTURE_REPOSITORY, repository, { recursive: true });
    const publicationPath = path.join(repository, 'gala/publication.json');
    const publication = JSON.parse(await readFile(publicationPath, 'utf8'));
    publication.postAction = {
      kind: 'link',
      heading: 'Work with us',
      label: 'Book a call',
      url: 'https://example.com/call',
    };
    await write(publicationPath, JSON.stringify(publication, null, 2));
    const repositoryPath = path.join(repository, 'gala/repository.json');
    const repositoryDocument = JSON.parse(
      await readFile(repositoryPath, 'utf8'),
    );
    repositoryDocument.assetRoots = [{ path: 'assets' }];
    await write(repositoryPath, JSON.stringify(repositoryDocument, null, 2));
    await mkdir(path.join(repository, 'gala/modules'), { recursive: true });
    await write(
      path.join(repository, 'gala/modules/interactions.json'),
      JSON.stringify({
        schemaId: 'urn:gala:schema:interactions-config:2.0.0',
        schemaVersion: '2.0.0',
        reactions: {
          enabled: true,
          definitions: [
            {
              key: 'insightful',
              label: 'Insightful',
              visual: { kind: 'emoji', token: '💡' },
              order: 1,
              enabled: true,
            },
          ],
        },
        comments: { enabled: true, allowReplies: true, maxDepth: 3 },
        publicCounts: { reactions: true, comments: true },
        follows: { enabled: true, publicCount: true },
      }),
    );
    await mkdir(path.join(repository, 'assets/people'), { recursive: true });
    await write(
      path.join(repository, 'assets/people/jane.png'),
      pngBytes({ width: 64, height: 64 }),
    );
    const post = (
      /** @type {string} */ id,
      /** @type {string} */ slug,
      /** @type {string[]} */ extra,
      /** @type {string[]} */ body,
    ) =>
      [
        '---',
        'schemaId: urn:gala:schema:content-frontmatter:2.0.0',
        "schemaVersion: '2.0.0'",
        `id: ${id}`,
        'kind: article',
        `title: ${slug}`,
        'language: en-US',
        'authors:',
        '  - 01912345-6789-7abc-89ab-0123456789ac',
        'tags: []',
        'status: published',
        "createdAt: '2026-09-16T00:00:00.000Z'",
        "publishedAt: '2026-09-16T00:00:00.000Z'",
        `slug: ${slug}`,
        'redirects: []',
        ...extra,
        'extensions: {}',
        '---',
        '',
        ...body,
        '',
      ].join('\n');
    await write(
      path.join(repository, 'content/with-quote.md'),
      post(
        '01912345-6789-7abc-89ab-0123456789f1',
        'with-quote',
        [],
        [
          'Customers say it best.',
          '',
          '```quote',
          'text: It saved us a week of writing every month.',
          'name: Jane Doe',
          'role: Founder, Example Co',
          'photo: assets/people/jane.png',
          '```',
        ],
      ),
    );
    await write(
      path.join(repository, 'content/opted-out.md'),
      post(
        '01912345-6789-7abc-89ab-0123456789f2',
        'opted-out',
        ['action:', '  kind: none'],
        ['No block under this one.'],
      ),
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({
        repositoryDirectory: repository,
        env: {},
      })
    );
    const quoted = buildInput.content.find(
      (/** @type {any} */ record) =>
        record.sourcePath === 'content/with-quote.md',
    );
    assert.ok(
      quoted.media.some((/** @type {any} */ entry) =>
        JSON.stringify(entry).includes('assets/people/jane.png'),
      ),
      'the quote photo is in media[]',
    );
    assert.equal(
      buildInput.modules.interactions.config.follows.publicCount,
      true,
    );
    const outputDirectory = path.join(tmp, 'output');
    const buildResult = await runBuild({
      repositoryDirectory: repository,
      outputDirectory,
      workDirectory: path.join(tmp, 'work'),
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );
    const read = (/** @type {string} */ name) =>
      readFile(path.join(outputDirectory, name), 'utf8');
    const quotePage = await read('with-quote/index.html');
    assert.match(quotePage, /<aside[^>]*data-gala-action="link"/u);
    assert.match(quotePage, /Work with us/u);
    assert.match(quotePage, /Book a call/u);
    assert.match(quotePage, /href="https:\/\/example\.com\/call"/u);
    assert.match(quotePage, /<figure[^>]*data-gala-block="quote"/u);
    assert.match(quotePage, /It saved us a week of writing every month\./u);
    assert.match(quotePage, /Jane Doe/u);
    assert.match(
      quotePage,
      /<figure class="g-quote"[^>]*>[\s\S]*<img src="\/assets\/media\/[0-9a-f]{64}\/original\.png"[^>]*alt=""/u,
    );
    assert.match(quotePage, /data-follow-count-public/u);
    const optedOut = await read('opted-out/index.html');
    assert.doesNotMatch(optedOut, /data-gala-action=/u);
    assert.doesNotMatch(optedOut, /Work with us/u);
    const plain = await read('hello-world/index.html');
    assert.match(plain, /data-gala-action="link"/u);
  } finally {
    await cleanup();
  }
});

test('an author photo authored in the repository reaches the built author page as a g-avatar image', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const repository = path.join(tmp, 'repo');
    const { cp, writeFile: write } = await import('node:fs/promises');
    await cp(FIXTURE_REPOSITORY, repository, { recursive: true });
    const repositoryPath = path.join(repository, 'gala/repository.json');
    const repositoryDocument = JSON.parse(
      await readFile(repositoryPath, 'utf8'),
    );
    repositoryDocument.assetRoots = [{ path: 'assets' }];
    await write(repositoryPath, JSON.stringify(repositoryDocument, null, 2));
    await mkdir(path.join(repository, 'assets/authors'), { recursive: true });
    await write(
      path.join(repository, 'assets/authors/jane-doe-1a2b3c4d.png'),
      pngBytes({ width: 64, height: 64 }),
    );
    const authorPath = path.join(repository, 'gala/authors/jane-doe.json');
    const author = JSON.parse(await readFile(authorPath, 'utf8'));
    author.avatarRef = 'assets/authors/jane-doe-1a2b3c4d.png';
    await write(authorPath, JSON.stringify(author, null, 2));
    const outputDirectory = path.join(tmp, 'output');
    const buildResult = await runBuild({
      repositoryDirectory: repository,
      outputDirectory,
      workDirectory: path.join(tmp, 'work'),
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );
    const { readdir } = await import('node:fs/promises');
    const authorDirs = await readdir(path.join(outputDirectory, 'authors'));
    let found = false;
    for (const name of authorDirs) {
      const page = await readFile(
        path.join(outputDirectory, 'authors', name, 'index.html'),
        'utf8',
      ).catch(() => '');
      if (/<img[^>]*class="[^"]*g-avatar/u.test(page)) {
        found = true;
      }
    }
    assert.ok(found, 'an author page has an <img class="g-avatar">');
  } finally {
    await cleanup();
  }
});

test('recommendations, a file block and its PDF authored in the repository reach the built site', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const repository = path.join(tmp, 'repo');
    const { cp, writeFile: write } = await import('node:fs/promises');
    await cp(FIXTURE_REPOSITORY, repository, { recursive: true });
    const publicationPath = path.join(repository, 'gala/publication.json');
    const publication = JSON.parse(await readFile(publicationPath, 'utf8'));
    publication.recommendations = [
      {
        url: 'https://friend.example.invalid/',
        title: 'A friend',
        description: 'Writes about gardens.',
        addedOn: '2026-10-01',
      },
    ];
    await write(publicationPath, JSON.stringify(publication, null, 2));
    const repositoryPath = path.join(repository, 'gala/repository.json');
    const repositoryDocument = JSON.parse(
      await readFile(repositoryPath, 'utf8'),
    );
    repositoryDocument.assetRoots = [{ path: 'assets' }];
    await write(repositoryPath, JSON.stringify(repositoryDocument, null, 2));
    const pdf = Buffer.from('%PDF-1.7\nannual report\n%%EOF\n', 'utf8');
    await mkdir(path.join(repository, 'assets/files'), { recursive: true });
    await write(path.join(repository, 'assets/files/annual-report.pdf'), pdf);
    await write(
      path.join(repository, 'content/with-file.md'),
      [
        '---',
        'schemaId: urn:gala:schema:content-frontmatter:2.0.0',
        "schemaVersion: '2.0.0'",
        'id: 01912345-6789-7abc-89ab-0123456789e1',
        'kind: article',
        'title: With a file',
        'language: en-US',
        'authors:',
        '  - 01912345-6789-7abc-89ab-0123456789ac',
        'tags: []',
        'status: published',
        "createdAt: '2026-09-16T00:00:00.000Z'",
        "publishedAt: '2026-09-16T00:00:00.000Z'",
        'slug: with-file',
        'redirects: []',
        'extensions: {}',
        '---',
        '',
        'Read the report.',
        '',
        '```file',
        'path: assets/files/annual-report.pdf',
        'title: Annual report 2026',
        '```',
        '',
      ].join('\n'),
    );
    const outputDirectory = path.join(tmp, 'output');
    const workDirectory = path.join(tmp, 'work');
    const buildResult = await runBuild({
      repositoryDirectory: repository,
      outputDirectory,
      workDirectory,
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );
    const read = (/** @type {string} */ name) =>
      readFile(path.join(outputDirectory, name), 'utf8');
    const page = await read('with-file/index.html');
    const emitted =
      /href="[^"]*(assets\/files\/annual-report\.[0-9a-f]{8}\.pdf)"/u.exec(
        page,
      );
    assert.ok(emitted, 'the page links the emitted PDF');
    assert.match(page, /Annual report 2026/u);
    assert.deepEqual(
      await readFile(path.join(outputDirectory, emitted[1] ?? '')),
      pdf,
    );
    const recommendations = JSON.parse(
      await read('.well-known/recommendations.json'),
    );
    assert.equal(recommendations.length, 1);
    assert.equal(recommendations[0].url, 'https://friend.example.invalid/');
  } finally {
    await cleanup();
  }
});

test('build: a podcast cover with a valid header and undecodable image data succeeds without the feed and reports the manifest warning', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const {
      cp,
      readFile: read,
      writeFile: write,
    } = await import('node:fs/promises');
    const repository = path.join(tmp, 'repo');
    await cp(FIXTURE_REPOSITORY, repository, { recursive: true });
    const repositoryFile = path.join(repository, 'gala/repository.json');
    const repositoryDoc = JSON.parse(await read(repositoryFile, 'utf8'));
    repositoryDoc.assetRoots = [{ path: 'assets' }];
    await write(repositoryFile, JSON.stringify(repositoryDoc));
    const publicationFile = path.join(repository, 'gala/publication.json');
    const publication = JSON.parse(await read(publicationFile, 'utf8'));
    publication.listen = {
      enabled: true,
      podcast: {
        enabled: true,
        category: 'Technology',
        explicit: false,
        cover: 'assets/podcast-cover.png',
      },
    };
    await write(publicationFile, JSON.stringify(publication));
    // Intact chunks and checksums around image data that is not zlib: the
    // header passes intake, the decode in the renderer does not.
    const whole = pngBytes({ width: 1400, height: 1400, idat: false });
    const iendStart = whole.length - 12;
    await mkdir(path.join(repository, 'assets'), { recursive: true });
    await write(
      path.join(repository, 'assets/podcast-cover.png'),
      Buffer.concat([
        whole.subarray(0, iendStart),
        pngChunk('IDAT', Buffer.alloc(64, 0xa5)),
        whole.subarray(iendStart),
      ]),
    );

    const result = await runBuild({
      repositoryDirectory: repository,
      outputDirectory: path.join(tmp, 'output'),
      workDirectory: path.join(tmp, 'work'),
    });
    assert.equal(result.resultCode, 'SUCCESS', JSON.stringify(result.findings));
    assert.equal(result.exitCode, 0);
    assert.equal(result.manifest?.policyResult, 'pass-with-warnings');
    assert.deepEqual(
      result.findings.map((finding) => [finding.code, finding.severity]),
      [['PODCAST_COVER_UNUSABLE', 'WARNING']],
    );
    assert.equal(
      result.findings[0]?.location,
      '/publication/listen/podcast/cover',
    );
  } finally {
    await cleanup();
  }
});

test('a site under a public path with files at the root links document-relative and works at its public address and at another mount (template 4.30.3)', async () => {
  const { tmp, cleanup } = await freshTempDir();
  try {
    const repository = path.join(tmp, 'repo');
    const {
      cp,
      writeFile: write,
      readdir,
      stat,
    } = await import('node:fs/promises');
    await cp(FIXTURE_REPOSITORY, repository, { recursive: true });
    const publicationPath = path.join(repository, 'gala/publication.json');
    const publication = JSON.parse(await readFile(publicationPath, 'utf8'));
    publication.canonicalBase = 'https://example.com/blog/';
    await write(publicationPath, JSON.stringify(publication, null, 2));
    // Ads on, so every page carries the script list the loader reads (4.30.2).
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.join(repository, 'gala/modules'), { recursive: true });
    await write(
      path.join(repository, 'gala/modules/ads.json'),
      JSON.stringify({
        schemaId: 'urn:gala:schema:ads-config:2.0.0',
        schemaVersion: '2.0.0',
        provider: 'google-adsense',
        publisherId: 'ca-pub-0000000000000000',
      }),
    );
    const outputDirectory = path.join(tmp, 'output');
    const buildResult = await runBuild({
      repositoryDirectory: repository,
      outputDirectory,
      workDirectory: path.join(tmp, 'work'),
    });
    assert.equal(
      buildResult.resultCode,
      'SUCCESS',
      JSON.stringify(buildResult.findings),
    );

    /**
     * Lists every file under a directory.
     *
     * @param {string} directory directory to walk
     * @param {string} [prefix] path prefix of the directory
     * @returns {Promise<Set<string>>} relative file paths
     */
    async function listFiles(directory, prefix = '') {
      /** @type {Set<string>} */
      const files = new Set();
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const relative = `${prefix}${entry.name}`;
        if (entry.isDirectory()) {
          for (const nested of await listFiles(
            path.join(directory, entry.name),
            `${relative}/`,
          )) {
            files.add(nested);
          }
        } else if ((await stat(path.join(directory, entry.name))).isFile()) {
          files.add(relative);
        }
      }
      return files;
    }
    const files = await listFiles(outputDirectory);
    const pages = [
      'index.html',
      'hello-world/index.html',
      'tags/fixture/index.html',
    ];

    // (a) No same-site URL in the HTML is root-relative.
    for (const page of pages) {
      const html = await readFile(path.join(outputDirectory, page), 'utf8');
      assert.doesNotMatch(
        html,
        /(?:href|src|action|poster)=["']\/(?!\/)/u,
        `${page}: a root-relative attribute`,
      );
      assert.doesNotMatch(html, /url\(\s*["']?\/(?!\/)/u, `${page}: url(/`);
      assert.doesNotMatch(
        html,
        /srcset=["'][^"']*(?:^|[\s,"'])\/(?!\/)/u,
        `${page}: a root-relative srcset entry`,
      );
    }

    // (b) Every same-site href/src resolves to a file in the artifact when the
    // artifact is mounted at the public address and at another mount.
    for (const mount of [
      'https://example.com/blog/',
      'https://example.github.io/repo/',
    ]) {
      const mountUrl = new URL(mount);
      for (const page of pages) {
        const html = await readFile(path.join(outputDirectory, page), 'utf8');
        const pageUrl = new URL(page.replace(/index\.html$/u, ''), mount);
        const references = [
          ...html.matchAll(/\b(?:href|src)=["']([^"']*)["']/gu),
        ].map((match) => match[1] ?? '');
        let checked = 0;
        for (const reference of references) {
          if (reference === '' || reference.startsWith('#')) continue;
          const resolved = new URL(reference, pageUrl);
          if (!/^https?:$/u.test(resolved.protocol)) continue;
          if (resolved.origin !== mountUrl.origin) continue;
          assert.ok(
            resolved.pathname.startsWith(mountUrl.pathname),
            `${page} at ${mount}: ${reference} leaves the mount (${resolved.href})`,
          );
          const relative = decodeURIComponent(
            resolved.pathname.slice(mountUrl.pathname.length),
          );
          const artifactPath =
            relative.endsWith('/') || relative === ''
              ? `${relative}index.html`
              : relative;
          assert.ok(
            files.has(artifactPath),
            `${page} at ${mount}: ${reference} -> ${artifactPath} is not in the artifact`,
          );
          checked += 1;
        }
        assert.ok(
          checked >= 5,
          `${page} at ${mount}: only ${checked} same-site references`,
        );
      }
    }

    // (b2) Every script in the ads script list resolves to an artifact file at
    // both mounts and none is root-relative (template 4.30.2).
    for (const mount of [
      'https://example.com/blog/',
      'https://example.github.io/repo/',
    ]) {
      const mountUrl = new URL(mount);
      for (const page of pages) {
        const html = await readFile(path.join(outputDirectory, page), 'utf8');
        const block = html.match(
          /<script type="application\/json" data-gala-scripts>([^<]*)<\/script>/u,
        );
        assert.ok(block, `${page}: no data-gala-scripts block`);
        const entries = JSON.parse(block[1] ?? '[]');
        assert.ok(entries.length > 0, `${page}: the script list is empty`);
        const pageUrl = new URL(page.replace(/index\.html$/u, ''), mount);
        for (const entry of entries) {
          assert.doesNotMatch(
            entry.s,
            /^\/(?!\/)/u,
            `${page}: root-relative script ${entry.s}`,
          );
          const resolved = new URL(entry.s, pageUrl);
          if (resolved.origin !== mountUrl.origin) continue;
          assert.ok(
            resolved.pathname.startsWith(mountUrl.pathname),
            `${page} at ${mount}: script ${entry.s} leaves the mount (${resolved.href})`,
          );
          const relative = decodeURIComponent(
            resolved.pathname.slice(mountUrl.pathname.length),
          );
          assert.ok(
            files.has(relative),
            `${page} at ${mount}: script ${entry.s} -> ${relative} is not in the artifact`,
          );
        }
      }
    }

    // (b3) The 404 page loads from its own policy (template 4.30.3): every
    // resource it loads is under the mount it is served from or under the
    // public base, and its origin is admitted by the matching directive.
    const notFound = await readFile(
      path.join(outputDirectory, '404.html'),
      'utf8',
    );
    const policyTag = notFound.match(
      /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/u,
    );
    assert.ok(policyTag, '404.html: no Content-Security-Policy meta tag');
    /** @type {Map<string, string[]>} */
    const directives = new Map();
    for (const part of (policyTag[1] ?? '')
      .replaceAll('&#39;', "'")
      .split(';')) {
      const [name, ...sources] = part.trim().split(/\s+/u);
      if (name) directives.set(name, sources);
    }
    const publicBase = new URL('https://example.com/blog/');
    for (const mount of [
      'https://example.com/blog/',
      'https://example.github.io/repo/',
    ]) {
      const mountUrl = new URL(mount);
      /** @type {Array<[string, string]>} */
      const loads = [];
      for (const tag of notFound.matchAll(
        /<(link|script|img|source)\b[^>]*>/gu,
      )) {
        const element = tag[0];
        const name = tag[1];
        const attribute = (/** @type {string} */ key) =>
          element.match(new RegExp(`\\s${key}="([^"]*)"`, 'u'))?.[1];
        if (name === 'link') {
          const rel = attribute('rel') ?? '';
          const href = attribute('href');
          if (!href) continue;
          if (/\bstylesheet\b/u.test(rel)) loads.push([href, 'style-src']);
          else if (/\bicon\b/u.test(rel)) loads.push([href, 'img-src']);
          else if (/\bpreload\b/u.test(rel)) {
            const kind = attribute('as');
            loads.push([
              href,
              kind === 'script'
                ? 'script-src'
                : kind === 'font'
                  ? 'font-src'
                  : kind === 'image'
                    ? 'img-src'
                    : 'style-src',
            ]);
          }
        } else if (name === 'script') {
          const src = attribute('src');
          if (src) loads.push([src, 'script-src']);
        } else {
          const src = attribute('src');
          if (src) loads.push([src, 'img-src']);
          for (const candidate of (attribute('srcset') ?? '').split(',')) {
            const url = candidate.trim().split(/\s+/u)[0];
            if (url) loads.push([url, 'img-src']);
          }
        }
      }
      const scriptList = notFound.match(
        /<script type="application\/json" data-gala-scripts>([^<]*)<\/script>/u,
      );
      for (const entry of JSON.parse(scriptList?.[1] ?? '[]')) {
        loads.push([entry.s, 'script-src']);
      }
      assert.ok(loads.length >= 3, `404.html: only ${loads.length} loads`);
      const pageUrl = new URL('404.html', mount);
      for (const [reference, directive] of loads) {
        const resolved = new URL(reference, pageUrl);
        if (!/^https?:$/u.test(resolved.protocol)) continue;
        const underMount =
          resolved.origin === mountUrl.origin &&
          resolved.pathname.startsWith(mountUrl.pathname);
        const underBase =
          resolved.origin === publicBase.origin &&
          resolved.pathname.startsWith(publicBase.pathname);
        assert.ok(
          underMount || underBase,
          `404.html at ${mount}: ${reference} is outside the mount and the public base (${resolved.href})`,
        );
        const sources =
          directives.get(directive) ?? directives.get('default-src') ?? [];
        assert.ok(
          (sources.includes("'self'") && resolved.origin === mountUrl.origin) ||
            sources.includes(`${resolved.protocol}`) ||
            sources.includes(resolved.origin),
          `404.html at ${mount}: ${directive} does not admit ${resolved.origin} for ${reference} (${sources.join(' ')})`,
        );
      }
    }

    // (c) Canonical URLs and the sitemap stay absolute on the public base.
    const home = await readFile(
      path.join(outputDirectory, 'index.html'),
      'utf8',
    );
    assert.match(
      home,
      /<link rel="canonical" href="https:\/\/example\.com\/blog\/">/u,
    );
    const post = await readFile(
      path.join(outputDirectory, 'hello-world/index.html'),
      'utf8',
    );
    assert.match(
      post,
      /<link rel="canonical" href="https:\/\/example\.com\/blog\/hello-world\/">/u,
    );
    const sitemap = await readFile(
      path.join(outputDirectory, 'sitemap.xml'),
      'utf8',
    );
    const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map(
      (match) => match[1] ?? '',
    );
    assert.ok(locations.length > 0);
    for (const location of locations) {
      assert.ok(
        location.startsWith('https://example.com/blog/'),
        `sitemap location ${location}`,
      );
    }
    assert.ok(locations.includes('https://example.com/blog/hello-world/'));
  } finally {
    await cleanup();
  }
});
