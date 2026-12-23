/**
 * The production workflow boundary that a generated publication crosses.
 *
 * A publication repository is declarative and deliberately has no
 * package.json or author-owned build script. The reusable workflow must
 * therefore carry that source into the sandbox, mount the already-installed
 * Galascribe toolchain read-only, and invoke the managed renderer directly.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import YAML from 'yaml';

import { ACTIVE_DIGEST_PROFILES } from '@rathnasgala2/schemas/digest-profiles';

import { THEME_CATALOG } from '../packages/publish-action/src/theme-catalog.js';
import { carrierDigest } from '../scripts/workflow/carrier.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// CI checks the user template out at its pinned commit beside the sources;
// a workstation falls back to the adjacent repository, then to the fixture.
const SIBLING_USER_TEMPLATE = path.join(ROOT, '.siblings/user-template');
const ADJACENT_USER_TEMPLATE = path.resolve(ROOT, '../user-template');
const PUBLICATION_SOURCE_CHOICE = existsSync(SIBLING_USER_TEMPLATE)
  ? SIBLING_USER_TEMPLATE
  : !process.env.WORKSPACE_ROOT && existsSync(ADJACENT_USER_TEMPLATE)
    ? ADJACENT_USER_TEMPLATE
    : path.join(
        ROOT,
        'packages/publish-action/test/fixtures/minimal-repository',
      );

// The real directory, never a link to it: copying a linked directory makes a link, and the
// "copy" the tests then change would be the checkout itself (this wrote test posts and a
// Storybook lock into a developer's user-template checkout on 2026-12-22).
const PUBLICATION_SOURCE_ROOT = realpathSync(PUBLICATION_SOURCE_CHOICE);

const SANDBOX_IMAGE = String(
  readFileSync(path.join(ROOT, 'scripts/sandbox-build.sh'), 'utf8').match(
    /^IMAGE="([^"]+)"/mu,
  )?.[1],
);
/**
 * Removes a directory the sandbox populated as another uid. The runner
 * cannot delete those entries itself, so the same pinned image does it
 * (offline) before the ordinary removal.
 *
 * @param {string} directory directory to remove
 */
function removeSandboxOutput(directory) {
  if (existsSync(directory)) {
    spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        'none',
        '--user',
        '0:0',
        '-v',
        `${directory}:/cleanup`,
        SANDBOX_IMAGE,
        'sh',
        '-c',
        'rm -rf /cleanup/* /cleanup/.[!.]*',
      ],
      { timeout: 60_000 },
    );
  }
  rmSync(directory, { recursive: true, force: true });
}

const DOCKER_PROBE = spawnSync(
  'docker',
  ['version', '--format', '{{.Server.Os}}'],
  { encoding: 'utf8', timeout: 20_000 },
);
const SKIP =
  DOCKER_PROBE.error === undefined && DOCKER_PROBE.status === 0
    ? false
    : 'a container runtime is required to execute the production sandbox';

/**
 * @param {string} command executable name or path
 * @param {string[]} args command arguments
 * @param {import('node:child_process').SpawnSyncOptions} [options] spawn options
 * @returns {import('node:child_process').SpawnSyncReturns<string>} completed process
 */
function run(command, args, options = {}) {
  const result =
    /** @type {import('node:child_process').SpawnSyncReturns<string>} */ (
      spawnSync(command, args, {
        cwd: ROOT,
        timeout: 120_000,
        ...options,
        encoding: 'utf8',
      })
    );
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr, result.error?.message]
      .filter(Boolean)
      .join('\n'),
  );
  return result;
}

/** @param {string} repository generated publication repository */
function publishContent(repository) {
  // The user template's two starter pages ship published since user-template 09d33b8 (the
  // owner's "about and welcome page published"); a template that still ships them as drafts
  // is published here so the build has public content either way.
  for (const relativePath of [
    'gala/theme-pages/about.md',
    'content/welcome-to-your-publication.md',
  ]) {
    const contentPath = path.join(repository, relativePath);
    if (!existsSync(contentPath)) {
      continue;
    }
    const before = readFileSync(contentPath, 'utf8');
    if (before.includes('status: published\n')) {
      continue;
    }
    const after = before.replace(
      'status: draft\n',
      "status: published\npublishedAt: '2026-09-30T17:31:26.000Z'\n",
    );
    assert.notEqual(
      after,
      before,
      `${relativePath} must be a draft or already published`,
    );
    writeFileSync(contentPath, after);
  }
}

/** The platform's public sharing document, as the networked step hands it over. */
const PLATFORM_SHARING = {
  networks: ['copy-link', 'x', 'bluesky', 'reddit', 'email'],
  defaults: ['copy-link', 'x', 'bluesky', 'reddit'],
  reddit: { community: 'Galascribe' },
};

function managedBuildCommand() {
  const workflow = YAML.parse(
    readFileSync(path.join(ROOT, '.github/workflows/publish-v2.yml'), 'utf8'),
  );
  const step = workflow.jobs.build.steps.find(
    (/** @type {any} */ candidate) =>
      candidate.name === 'Run the Galascribe build in the isolated sandbox',
  );
  assert.ok(step, 'the production sandbox-build step must exist');
  const match = String(step.run).match(/--command "([^"]+)"/u);
  assert.ok(
    match?.[1],
    'the production step must pass an explicit managed command',
  );
  return match[1].replace('${REF_KIND}', 'candidate');
}

/**
 * Build a copy of the publication source through the real carrier and the
 * production sandbox command, then hand the result to `check`.
 *
 * @param {(repository: string) => void} customize changes the copy before it is built
 * @param {(result: {output: string, repository: string}) => void} check asserts on the build
 */
function buildPublication(customize, check) {
  // The toolchain mount is the repository, so the output root cannot live
  // inside it; the runner temporary directory is the writable alternative.
  const temporaryRoot = mkdtempSync(
    path.join(
      process.env.RUNNER_TEMP || tmpdir(),
      'gala-publication-workflow-',
    ),
  );
  try {
    const generatedRepository = path.join(temporaryRoot, 'generated');
    const inbox = path.join(temporaryRoot, 'inbox');
    const decoded = path.join(temporaryRoot, 'decoded');
    const output = path.join(temporaryRoot, 'output');
    const carrier = path.join(inbox, 'verified-inputs-v2.bin');

    cpSync(PUBLICATION_SOURCE_ROOT, generatedRepository, {
      recursive: true,
      filter(source) {
        const relative = path.relative(PUBLICATION_SOURCE_ROOT, source);
        return relative !== '.git' && !relative.startsWith(`.git${path.sep}`);
      },
    });
    assert.equal(
      lstatSync(generatedRepository).isSymbolicLink(),
      false,
      'the generated repository must be a copy, never a link to the source',
    );
    publishContent(generatedRepository);
    customize(generatedRepository);
    assert.equal(
      existsSync(path.join(generatedRepository, 'package.json')),
      false,
      'managed publication repositories must remain package-free',
    );

    mkdirSync(inbox);
    const carrierEnvironment = { ...process.env };
    delete carrierEnvironment.GITHUB_ACTIONS;
    delete carrierEnvironment.GITHUB_SHA;
    run(
      process.execPath,
      [
        'scripts/workflow/build-verified-inputs.mjs',
        '--source',
        generatedRepository,
        '--out',
        carrier,
      ],
      { env: carrierEnvironment },
    );
    const digest = carrierDigest(readFileSync(carrier));
    run(process.execPath, [
      'scripts/workflow/decode-carrier.mjs',
      '--inbox',
      inbox,
      '--expected-digest',
      digest,
      '--out',
      decoded,
    ]);

    // The platform sharing list is handed over the way the workflow's
    // networked step does it; the sandbox has no network of its own.
    const sharingDirectory = path.join(temporaryRoot, 'sharing');
    mkdirSync(sharingDirectory);
    writeFileSync(
      path.join(sharingDirectory, 'sharing.json'),
      JSON.stringify(PLATFORM_SHARING),
    );

    run(
      'scripts/sandbox-build.sh',
      [
        '--source',
        path.join(decoded, 'source'),
        '--output',
        output,
        '--toolchain',
        ROOT,
        '--sharing-dir',
        sharingDirectory,
        '--command',
        managedBuildCommand(),
        '--timeout-seconds',
        '90',
        '--memory',
        '2g',
        '--cpus',
        '2',
      ],
      {
        env: {
          ...process.env,
          GITHUB_ACTIONS: 'true',
          GITHUB_SHA: '1c14dcdff9501ef74b8b7a5897fba69c586fa76a',
          GITHUB_REPOSITORY: 'fixture-owner/generated-publication',
          GITHUB_REPOSITORY_ID: '1152869454',
          GITHUB_REPOSITORY_OWNER_ID: '192749255',
          GITHUB_WORKFLOW_REF:
            'fixture-owner/generated-publication/.github/workflows/gala-publish-v2.yml@refs/heads/gala/candidate/019d0000-0000-7000-8000-000000000001',
          GITHUB_WORKFLOW: 'Gala preview and publish',
          GITHUB_RUN_ID: '36751986275',
          GITHUB_RUN_ATTEMPT: '1',
          GALA_BUILD_EPOCH: '2026-09-30T17:31:26.000Z',
        },
      },
    );

    check({ output, repository: generatedRepository });
  } finally {
    removeSandboxOutput(path.join(temporaryRoot, 'output'));
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

test(
  'a package-free publication source builds through the real carrier and production sandbox command',
  { skip: SKIP },
  () => {
    buildPublication(
      () => {},
      ({ output, repository }) => {
        const manifest = JSON.parse(
          readFileSync(
            path.join(output, 'work/artifact-manifest.json'),
            'utf8',
          ),
        );
        assert.equal(
          manifest.schemaId,
          'urn:gala:schema:artifact-manifest:2.0.0',
        );
        assert.ok(manifest.routes.length > 0);
        assert.ok(existsSync(path.join(output, 'artifact/index.html')));
        const expectedArticle = existsSync(
          path.join(repository, 'gala/theme-pages/about.md'),
        )
          ? 'about/index.html'
          : 'hello-world/index.html';
        assert.ok(existsSync(path.join(output, 'artifact', expectedArticle)));
      },
    );
  },
);

test(
  'a site without its own share targets gets the platform list in a network-less production build',
  { skip: SKIP },
  () => {
    buildPublication(
      (repository) => {
        const file = path.join(repository, 'gala/publication.json');
        const publication = JSON.parse(readFileSync(file, 'utf8'));
        delete publication.sharing;
        writeFileSync(file, JSON.stringify(publication));
        // An article of its own, so no particular post has to exist in the source.
        const authorsDirectory = path.join(repository, 'gala/authors');
        const authorFile = readdirSync(authorsDirectory)
          .filter((name) => name.endsWith('.json'))
          .sort()[0];
        assert.ok(authorFile, 'the source must declare an author');
        const author = JSON.parse(
          readFileSync(path.join(authorsDirectory, authorFile), 'utf8'),
        );
        writeFileSync(
          path.join(repository, 'content/share-article.md'),
          [
            '---',
            'schemaId: urn:gala:schema:content-frontmatter:2.0.0',
            "schemaVersion: '2.0.0'",
            'id: 01912345-6789-7abc-89ab-0123456789f2',
            'kind: article',
            'title: Share article',
            'language: en-US',
            'authors:',
            `  - ${author.id}`,
            'tags: []',
            'status: published',
            "createdAt: '2026-09-15T00:00:00.000Z'",
            "publishedAt: '2026-09-15T00:00:00.000Z'",
            'slug: share-article',
            'redirects: []',
            'extensions: {}',
            '---',
            '',
            '# Share article',
            '',
            'Body.',
            '',
          ].join('\n'),
        );
        // An article with a supported and an unsupported diagram fence.
        writeFileSync(
          path.join(repository, 'content/diagram-article.md'),
          [
            '---',
            'schemaId: urn:gala:schema:content-frontmatter:2.0.0',
            "schemaVersion: '2.0.0'",
            'id: 01912345-6789-7abc-89ab-0123456789f3',
            'kind: article',
            'title: Diagram article',
            'language: en-US',
            'authors:',
            `  - ${author.id}`,
            'tags: []',
            'status: published',
            "createdAt: '2026-09-15T00:00:00.000Z'",
            "publishedAt: '2026-09-15T00:00:00.000Z'",
            'slug: diagram-article',
            'social:',
            '  title: Card headline for diagram',
            'redirects: []',
            'extensions: {}',
            '---',
            '',
            '# Diagram article',
            '',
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
          ].join('\n'),
        );
      },
      ({ output }) => {
        const buildInput = JSON.parse(
          readFileSync(path.join(output, 'work/build-input.json'), 'utf8'),
        );
        assert.deepEqual(
          buildInput.publication.sharing.targets,
          PLATFORM_SHARING.defaults,
        );
        assert.equal(
          buildInput.publication.sharing.reddit.community,
          'Galascribe',
        );
        const page = readFileSync(
          path.join(output, 'artifact/share-article/index.html'),
          'utf8',
        );
        assert.match(page, /class="g-share"/u);
        for (const target of ['x', 'bluesky', 'reddit']) {
          assert.match(page, new RegExp(`data-share="${target}"`, 'u'));
        }
        assert.match(page, /reddit\.com\/r\/Galascribe\/submit/u);
        // Template 4.27.0: the diagram is drawn inside the network-less
        // sandbox into one light and one dark SVG; an unsupported type stays code.
        const mediaRoot = path.join(output, 'artifact/assets/media');
        const diagramFiles = readdirSync(mediaRoot).flatMap((hash) =>
          readdirSync(path.join(mediaRoot, hash))
            .filter((name) => /^diagram-(light|dark)\.svg$/u.test(name))
            .map((name) => `assets/media/${hash}/${name}`),
        );
        assert.deepEqual(
          diagramFiles.map((file) => path.basename(file)).sort(),
          ['diagram-dark.svg', 'diagram-light.svg'],
        );
        for (const file of diagramFiles) {
          const svg = readFileSync(path.join(output, 'artifact', file), 'utf8');
          assert.match(svg, /^<svg /u);
          assert.doesNotMatch(svg, /fonts\.googleapis|@import|<script/u);
          assert.deepEqual(
            [...svg.matchAll(/https?:\/\/[^"'\s)]*/gu)]
              .map((match) => match[0])
              .filter((url) => !url.startsWith('http://www.w3.org/')),
            [],
          );
        }
        const diagramPage = readFileSync(
          path.join(output, 'artifact/diagram-article/index.html'),
          'utf8',
        );
        assert.match(
          diagramPage,
          /<figure class="g-diagram" data-gala-block="mermaid">/u,
        );
        for (const file of diagramFiles) {
          assert.ok(diagramPage.includes(file));
        }
        assert.ok(
          existsSync(path.join(output, 'artifact/assets/gala-diagram-v1.js')),
        );
        const manifest = readFileSync(
          path.join(output, 'work/artifact-manifest.json'),
          'utf8',
        );
        assert.ok(manifest.includes('assets/gala-diagram-v1.js'));
        assert.doesNotMatch(diagramPage, /data-gala-block="gantt"/u);
        assert.match(diagramPage, /Not a supported diagram/u);
        // Template 4.30.0: social.title is the share-card text only; the
        // document <title> keeps the post title.
        const diagramHead =
          /<head[\s\S]*?<\/head>/u.exec(diagramPage)?.[0] ?? '';
        assert.match(
          diagramHead,
          /<meta property="og:title" content="Card headline for diagram">/u,
        );
        assert.doesNotMatch(
          /<title>[\s\S]*?<\/title>/u.exec(diagramHead)?.[0] ?? '',
          /Card headline for diagram/u,
        );
        // Template 4.29.0: the head carries exactly one generator meta tag.
        assert.equal(
          diagramPage.split(
            '<meta name="generator" content="Eleventy (Galascribe)">',
          ).length - 1,
          1,
        );
        assert.match(
          /<head[\s\S]*?<\/head>/u.exec(diagramPage)?.[0] ?? '',
          /<meta name="generator" content="Eleventy \(Galascribe\)">/u,
        );
        // Template 4.28.0: the five content blocks render as figures; a malformed
        // fence stays an ordinary code block.
        /**
         * @param {string} cls class name
         * @returns {string[]} the opening tags of the figures with that class
         */
        const figureOf = (cls) =>
          [...diagramPage.matchAll(/<figure\b[^>]*>/gu)]
            .map((m) => m[0])
            .filter((tag) =>
              new RegExp(`class="[^"]*\\b${cls}\\b`, 'u').test(tag),
            );
        const callout = figureOf('g-callout');
        assert.equal(callout.length, 1);
        assert.match(callout[0] ?? '', /data-gala-callout="warning"/u);
        assert.match(callout[0] ?? '', /role="note"/u);
        assert.match(
          diagramPage,
          /<figure[^>]*g-callout[\s\S]*?<a [^>]*href="https:\/\/example\.org\/restore"[^>]*>restore guide<\/a>[\s\S]*?<\/figure>/u,
        );
        assert.match(
          diagramPage,
          /<figure[^>]*g-steps[^>]*>[\s\S]*?<ol\b[\s\S]*?<\/figure>/u,
        );
        assert.equal(figureOf('g-steps').length, 1);
        assert.equal(figureOf('g-stats').length, 1);
        assert.equal(figureOf('g-compare').length, 1);
        assert.equal(figureOf('g-cta').length, 1);
        const ctaLink = diagramPage.match(
          /<figure[^>]*g-cta[\s\S]*?<a ([^>]*)>[\s\S]*?<\/figure>/u,
        );
        assert.ok(ctaLink);
        assert.match(ctaLink[1] ?? '', /class="[^"]*\bg-btn\b/u);
        assert.match(ctaLink[1] ?? '', /rel="[^"]*\bnoopener\b/u);
        assert.match(ctaLink[1] ?? '', /href="https:\/\/galascribe\.com\/?"/u);
        assert.match(diagramPage, /<pre[^>]*>[\s\S]*?value2: 9/u);
        assert.equal(
          [...diagramPage.matchAll(/<figure\b[^>]*g-stats/gu)].length,
          1,
        );
        // Template 4.31.0: two empty pagebreak fences become two markers and link
        // the reader script (shipped in the site); a post with no fence does not
        // link it; the feed entry carries the whole post with two rules; a pagebreak
        // fence with a body stays an ordinary code block.
        const built = (/** @type {string} */ name) =>
          readFileSync(path.join(output, 'artifact', name), 'utf8');
        assert.equal(figureOf('g-pagebreak').length, 2);
        assert.match(
          diagramPage,
          /<script[^>]*src="[^"]*assets\/gala-pages-v1\.js"/u,
        );
        assert.match(built('assets/gala-pages-v1.js'), /\S/u);
        assert.doesNotMatch(page, /gala-pages-v1\.js/u);
        assert.doesNotMatch(page, /g-pagebreak/u);
        assert.match(diagramPage, /<pre[^>]*>[\s\S]*?not empty/u);
        const feedEntry = built('feed/atom.xml')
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
      },
    );
  },
);
/**
 * A decodable square PNG (8-bit grey, all black) of the given side.
 *
 * @param {number} side width and height in pixels
 * @param {Buffer} [imageData] the IDAT payload; defaults to valid zlib data
 * @returns {Buffer} the file
 */
function squarePng(
  side,
  imageData = deflateSync(Buffer.alloc((side + 1) * side)),
) {
  /**
   * @param {string} type chunk type
   * @param {Buffer} data chunk data
   * @returns {Buffer} the chunk
   */
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', imageData),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Enables Listen with a podcast cover in the copied source, declaring the
 * `assets` root only when the source does not already, and writes the cover.
 *
 * @param {string} repository the copied publication source
 * @param {Buffer} cover the cover image bytes
 */
function enablePodcast(repository, cover) {
  const repositoryFile = path.join(repository, 'gala/repository.json');
  const repositoryDoc = JSON.parse(readFileSync(repositoryFile, 'utf8'));
  const roots = repositoryDoc.assetRoots ?? [];
  if (!roots.some((/** @type {any} */ root) => root.path === 'assets')) {
    repositoryDoc.assetRoots = [...roots, { path: 'assets' }];
    writeFileSync(repositoryFile, JSON.stringify(repositoryDoc));
  }
  const publicationFile = path.join(repository, 'gala/publication.json');
  const publication = JSON.parse(readFileSync(publicationFile, 'utf8'));
  publication.listen = {
    enabled: true,
    podcast: {
      enabled: true,
      category: 'Technology',
      explicit: false,
      cover: 'assets/podcast-cover.png',
    },
  };
  writeFileSync(publicationFile, JSON.stringify(publication));
  mkdirSync(path.join(repository, 'assets'), { recursive: true });
  writeFileSync(path.join(repository, 'assets/podcast-cover.png'), cover);
}

/**
 * Writes an article of its own, with Listen audio, so no particular post has
 * to exist in the source; its author is the first the source declares.
 *
 * @param {string} repository the copied publication source
 * @param {Buffer} audio the audio file bytes
 */
function addListenArticle(repository, audio) {
  const authorsDirectory = path.join(repository, 'gala/authors');
  const authorFile = readdirSync(authorsDirectory)
    .filter((name) => name.endsWith('.json'))
    .sort()[0];
  assert.ok(authorFile, 'the source must declare an author');
  const author = JSON.parse(
    readFileSync(path.join(authorsDirectory, authorFile), 'utf8'),
  );
  mkdirSync(path.join(repository, 'assets/listen'), { recursive: true });
  writeFileSync(path.join(repository, 'assets/listen/episode.mp3'), audio);
  writeFileSync(
    path.join(repository, 'content/listen-episode.md'),
    [
      '---',
      'schemaId: urn:gala:schema:content-frontmatter:2.0.0',
      "schemaVersion: '2.0.0'",
      'id: 01912345-6789-7abc-89ab-0123456789f1',
      'kind: article',
      'title: Listen episode',
      'language: en-US',
      'authors:',
      `  - ${author.id}`,
      'tags: []',
      'status: published',
      "createdAt: '2026-09-15T00:00:00.000Z'",
      "publishedAt: '2026-09-15T00:00:00.000Z'",
      'slug: listen-episode',
      'redirects: []',
      'extensions: {}',
      'listen:',
      '  audio: assets/listen/episode.mp3',
      '  durationSeconds: 60',
      '  format: conversation',
      '---',
      '',
      'An episode with audio.',
      '',
    ].join('\n'),
  );
}

test(
  'a publication with Listen audio and a podcast cover builds /feed/podcast.xml with the audio enclosure through the production sandbox command',
  { skip: SKIP },
  () => {
    const audio = Buffer.concat([
      Buffer.from('ID3', 'latin1'),
      Buffer.alloc(2048, 7),
    ]);
    buildPublication(
      (repository) => {
        enablePodcast(repository, squarePng(1400));
        addListenArticle(repository, audio);
      },
      ({ output }) => {
        const feed = path.join(output, 'artifact/feed/podcast.xml');
        assert.ok(existsSync(feed), 'feed/podcast.xml must be built');
        const xml = readFileSync(feed, 'utf8');
        assert.match(xml, /<enclosure [^>]*type="audio\/mpeg"/u);
        assert.match(xml, /length="2051"/u);
        assert.match(xml, /assets\/listen\/listen-episode\.[0-9a-f]{8}\.mp3/u);
      },
    );
  },
);

test(
  'a podcast cover that is not square does not fail the build: the site publishes without feed/podcast.xml',
  { skip: SKIP },
  () => {
    buildPublication(
      (repository) => {
        enablePodcast(repository, squarePng(300));
      },
      ({ output }) => {
        assert.ok(existsSync(path.join(output, 'artifact/index.html')));
        assert.equal(
          existsSync(path.join(output, 'artifact/feed/podcast.xml')),
          false,
        );
      },
    );
  },
);

test(
  'a podcast cover with a valid header and undecodable image data does not fail the build: the site publishes without feed/podcast.xml',
  { skip: SKIP },
  () => {
    const audio = Buffer.concat([
      Buffer.from('ID3', 'latin1'),
      Buffer.alloc(2048, 7),
    ]);
    // A 1400 pixel square PNG with intact chunks and checksums whose image
    // data is not zlib: the header passes intake, the decode does not.
    const broken = squarePng(1400, Buffer.alloc(64, 0xa5));
    buildPublication(
      (repository) => {
        enablePodcast(repository, broken);
        addListenArticle(repository, audio);
      },
      ({ output }) => {
        assert.ok(existsSync(path.join(output, 'artifact/index.html')));
        assert.equal(
          existsSync(path.join(output, 'artifact/feed/podcast.xml')),
          false,
        );
        const manifest = JSON.parse(
          readFileSync(
            path.join(output, 'work/artifact-manifest.json'),
            'utf8',
          ),
        );
        assert.equal(manifest.policyResult, 'pass-with-warnings');
        assert.deepEqual(
          manifest.findings.map((/** @type {any} */ finding) => finding.code),
          ['PODCAST_COVER_UNUSABLE'],
        );
      },
    );
  },
);

/**
 * Make the generated repository a Storybook site: its lock names the Storybook
 * catalog row and the renderer that draws it, and its appearance selects it.
 *
 * @param {string} repository generated publication repository
 * @param {string} templateVersion the renderer version the lock names
 */
function selectStorybook(repository, templateVersion) {
  const lockFile = path.join(repository, 'gala.lock.json');
  const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
  lock.theme = {
    ...THEME_CATALOG.find(
      (entry) => entry.package === '@rathnasgala2/theme-storybook',
    ),
  };
  lock.template.version = templateVersion;
  lock.lockDigest = /** @type {any} */ (ACTIVE_DIGEST_PROFILES.lock).digest(
    lock,
  );
  writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  const repositoryDocument = JSON.parse(
    readFileSync(path.join(repository, 'gala/repository.json'), 'utf8'),
  );
  const appearanceFile = path.join(repository, repositoryDocument.appearance);
  const appearance = JSON.parse(readFileSync(appearanceFile, 'utf8'));
  appearance.theme = '@rathnasgala2/theme-storybook@^4.0.0';
  writeFileSync(appearanceFile, `${JSON.stringify(appearance, null, 2)}\n`);
}

test(
  'a Storybook site builds the library home, the book article, the reader assets and the fonts through the production sandbox command',
  { skip: SKIP },
  () => {
    buildPublication(
      (repository) => selectStorybook(repository, '4.32.0'),
      ({ output, repository }) => {
        const manifest = JSON.parse(
          readFileSync(
            path.join(output, 'work/artifact-manifest.json'),
            'utf8',
          ),
        );
        const home = readFileSync(
          path.join(output, 'artifact/index.html'),
          'utf8',
        );
        assert.match(home, /data-gala-home-layout="library"/u);
        assert.match(home, /\bdata-gala-library\b/u);
        assert.match(
          home,
          /<script src="\/assets\/gala-library-v1\.js" defer/u,
        );
        const articlePath = existsSync(
          path.join(repository, 'gala/theme-pages/about.md'),
        )
          ? 'about/index.html'
          : 'hello-world/index.html';
        const article = readFileSync(
          path.join(output, 'artifact', articlePath),
          'utf8',
        );
        assert.match(article, /data-gala-article-layout="book"/u);
        assert.match(
          article,
          /<script src="\/assets\/gala-reader-v1\.js" defer/u,
        );
        assert.match(article, /href="\/assets\/gala-reader-v1\.css"/u);
        const listed = manifest.assets.map(
          (/** @type {any} */ asset) => asset.path,
        );
        for (const asset of [
          'assets/gala-library-v1.js',
          'assets/gala-reader-v1.js',
          'assets/gala-reader-v1.css',
          'assets/fonts/literata-latin-400-normal-v1.woff2',
          'assets/fonts/literata-latin-700-italic-v1.woff2',
        ]) {
          assert.ok(listed.includes(asset), `${asset} is in the manifest`);
          assert.ok(
            existsSync(path.join(output, 'artifact', asset)),
            `${asset} is in the output`,
          );
        }
        assert.equal(
          manifest.composition.theme.package,
          '@rathnasgala2/theme-storybook',
        );
      },
    );
  },
);

test(
  'a Storybook lock that names a renderer older than 4.32.0 is refused in the production sandbox before anything is built',
  { skip: SKIP },
  () => {
    assert.throws(
      () =>
        buildPublication(
          (repository) => selectStorybook(repository, '4.31.0'),
          () => assert.fail('no build may run'),
        ),
      /LOCK_THEME_TEMPLATE_TOO_OLD/u,
    );
  },
);
