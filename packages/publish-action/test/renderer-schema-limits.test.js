/**
 * What intake accepts and refuses for the members that template 4.32.0 no
 * longer strips before schema validation (schemas 3.69.0 defines them, so the
 * schema's own limits apply at render time): a podcast's `category`,
 * `description` and `ownerEmail`, a recommendation, a PDF, `modules.ads`, a
 * post's `social` and the publication's `embeds`.
 *
 * Each case builds a copy of the fixture through `runBuild` and records two
 * facts: whether intake accepts the repository, and what the whole build
 * returns. A case where intake accepts and the build then fails is a site that
 * passes intake and fails in the renderer. These tests document today's
 * behaviour; they are not a statement of what it should be (the two cases
 * marked GAP are looser at intake than the renderer's checks).
 */

import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import './stub-sharing-fetch.js';
import { fileURLToPath } from 'node:url';

import { pngBytes } from './image-bytes.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures/minimal-repository');
process.env.WORKSPACE_ROOT ??= path.resolve(HERE, '../../../..');

const { runBuild } = await import('../src/commands/build.js');
const { buildBuildInputFromRepository } =
  await import('../src/normalize/repository-intake.js');

/**
 * @param {string} file JSON file
 * @returns {Promise<any>} parsed
 */
async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

/**
 * @param {string} file JSON file
 * @param {unknown} value the document
 * @returns {Promise<void>} resolves once written
 */
function writeJson(file, value) {
  return writeFile(file, JSON.stringify(value, null, 2));
}

/**
 * Switch Listen and the podcast on with a valid 1400 pixel cover.
 *
 * @param {Record<string, unknown>} settings podcast members to add or replace
 * @returns {(dir: string) => Promise<void>} the edit
 */
const podcast = (settings) => async (dir) => {
  const repositoryFile = path.join(dir, 'gala/repository.json');
  const repository = await readJson(repositoryFile);
  repository.assetRoots = [{ path: 'assets' }];
  await writeJson(repositoryFile, repository);
  const publicationFile = path.join(dir, 'gala/publication.json');
  const publication = await readJson(publicationFile);
  publication.listen = {
    enabled: true,
    podcast: {
      enabled: true,
      category: 'Technology',
      explicit: false,
      cover: 'assets/cover.png',
      ...settings,
    },
  };
  await writeJson(publicationFile, publication);
  await mkdir(path.join(dir, 'assets'), { recursive: true });
  await writeFile(
    path.join(dir, 'assets/cover.png'),
    pngBytes({ width: 1400, height: 1400 }),
  );
};

/**
 * @param {(publication: any) => void} edit changes `gala/publication.json`
 * @returns {(dir: string) => Promise<void>} the edit
 */
const publication = (edit) => async (dir) => {
  const file = path.join(dir, 'gala/publication.json');
  const document = await readJson(file);
  edit(document);
  await writeJson(file, document);
};

/** @param {unknown[]} recommendations the list @returns {(dir: string) => Promise<void>} the edit */
const recommendations = (recommendations) =>
  publication((document) => {
    document.recommendations = recommendations;
  });

const ADS = {
  schemaId: 'urn:gala:schema:ads-config:2.0.0',
  schemaVersion: '2.0.0',
  provider: 'google-adsense',
  publisherId: 'ca-pub-1234567890123456',
};

/**
 * @param {Record<string, unknown>} document `gala/modules/ads.json`
 * @returns {(dir: string) => Promise<void>} the edit
 */
const ads = (document) => async (dir) => {
  await mkdir(path.join(dir, 'gala/modules'), { recursive: true });
  await writeJson(path.join(dir, 'gala/modules/ads.json'), document);
};

/**
 * @param {string} frontMatter extra front matter lines
 * @returns {(dir: string) => Promise<void>} the edit
 */
const post = (frontMatter) => async (dir) => {
  const file = path.join(dir, 'content/hello-world.md');
  const text = await readFile(file, 'utf8');
  await writeFile(
    file,
    text.replace('extensions: {}\n', `extensions: {}\n${frontMatter}\n`),
  );
};

/**
 * @param {number} bytes the PDF's size
 * @returns {(dir: string) => Promise<void>} the edit
 */
const pdf = (bytes) => async (dir) => {
  const repositoryFile = path.join(dir, 'gala/repository.json');
  const repository = await readJson(repositoryFile);
  repository.assetRoots = [{ path: 'assets' }];
  await writeJson(repositoryFile, repository);
  await mkdir(path.join(dir, 'assets/files'), { recursive: true });
  const file = Buffer.alloc(bytes, 0x20);
  file.write('%PDF-1.7\n', 0);
  await writeFile(path.join(dir, 'assets/files/big.pdf'), file);
  const article = path.join(dir, 'content/hello-world.md');
  await writeFile(
    article,
    `${await readFile(article, 'utf8')}\n\`\`\`file\npath: assets/files/big.pdf\ntitle: Big\n\`\`\`\n`,
  );
};

const FRIEND = 'https://friend.example.invalid/';
const ACCEPTED = { intake: 'accepts', resultCode: 'SUCCESS', codes: [] };
const SCHEMA_REFUSED = {
  intake: 'refuses',
  resultCode: 'UNSAFE_INPUT',
  codes: ['SCHEMA_VALIDATION_FAILED'],
};
/** The feed is left out with a warning; the site publishes. */
const FEED_DROPPED = {
  intake: 'accepts',
  resultCode: 'SUCCESS',
  codes: ['PODCAST_SETTING_UNUSABLE'],
};
/** GAP: intake accepts, the renderer's own check then fails the build. */
const RENDERER_REFUSES = {
  intake: 'accepts',
  resultCode: 'UNSAFE_INPUT',
  codes: ['UNCLASSIFIED_FAILURE'],
};

/** @type {[string, (dir: string) => Promise<void>, {intake: string, resultCode: string, codes: string[]}][]} */
const CASES = [
  [
    'podcast category of 60 characters',
    podcast({ category: 'x'.repeat(60) }),
    ACCEPTED,
  ],
  [
    'podcast category of 61 characters',
    podcast({ category: 'x'.repeat(61) }),
    SCHEMA_REFUSED,
  ],
  [
    'podcast description of 600 characters',
    podcast({ description: 'y'.repeat(600) }),
    ACCEPTED,
  ],
  [
    'podcast description of 601 characters',
    podcast({ description: 'y'.repeat(601) }),
    SCHEMA_REFUSED,
  ],
  [
    'podcast description with a line break',
    podcast({ description: 'a\nb' }),
    FEED_DROPPED,
  ],
  ['podcast ownerEmail a@b.co', podcast({ ownerEmail: 'a@b.co' }), ACCEPTED],
  [
    'podcast ownerEmail with a space',
    podcast({ ownerEmail: 'a b@c.co' }),
    SCHEMA_REFUSED,
  ],
  [
    'podcast ownerEmail without a dotted domain',
    podcast({ ownerEmail: 'a@b' }),
    FEED_DROPPED,
  ],
  [
    'podcast ownerEmail with angle brackets',
    podcast({ ownerEmail: '<x>@y.co' }),
    FEED_DROPPED,
  ],
  [
    'recommendation with a plain title',
    recommendations([{ url: FRIEND, title: 'A friend' }]),
    ACCEPTED,
  ],
  [
    'recommendation title with markup',
    recommendations([{ url: FRIEND, title: 'A <b>friend</b>' }]),
    SCHEMA_REFUSED,
  ],
  [
    'recommendation title of 81 characters',
    recommendations([{ url: FRIEND, title: 'x'.repeat(81) }]),
    SCHEMA_REFUSED,
  ],
  [
    'recommendation description of 301 characters',
    recommendations([
      { url: FRIEND, title: 'A', description: 'x'.repeat(301) },
    ]),
    SCHEMA_REFUSED,
  ],
  [
    'GAP: two recommendations with one address',
    recommendations([
      { url: FRIEND, title: 'A' },
      { url: FRIEND, title: 'B' },
    ]),
    RENDERER_REFUSES,
  ],
  [
    'GAP: a recommendation day that does not exist',
    recommendations([{ url: FRIEND, title: 'A', addedOn: '2026-02-30' }]),
    RENDERER_REFUSES,
  ],
  ['a PDF of exactly 10 MiB', pdf(10_485_760), ACCEPTED],
  [
    'a PDF of 10 MiB plus one byte',
    pdf(10_485_761),
    {
      intake: 'refuses',
      resultCode: 'UNSAFE_INPUT',
      codes: ['MEDIA_LIMIT_EXCEEDED'],
    },
  ],
  ['ads with a valid publisher id', ads(ADS), ACCEPTED],
  [
    'ads with a short publisher id',
    ads({ ...ADS, publisherId: 'ca-pub-123' }),
    SCHEMA_REFUSED,
  ],
  [
    'ads with a member the schema does not know',
    ads({ ...ADS, extra: 1 }),
    SCHEMA_REFUSED,
  ],
  [
    'social title of 200 characters',
    post(`social:\n  title: ${JSON.stringify('t'.repeat(200))}`),
    ACCEPTED,
  ],
  [
    'social title of 201 characters',
    post(`social:\n  title: ${JSON.stringify('t'.repeat(201))}`),
    SCHEMA_REFUSED,
  ],
  [
    'embeds with a lower-case origin',
    publication((document) => {
      document.embeds = { allowedOrigins: ['https://example.com'] };
    }),
    ACCEPTED,
  ],
  [
    'embeds with an upper-case origin',
    publication((document) => {
      document.embeds = { allowedOrigins: ['https://Example.com'] };
    }),
    SCHEMA_REFUSED,
  ],
];

for (const [name, edit, expected] of CASES) {
  test(`intake and build for ${name}`, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gala-limits-'));
    const out = await mkdtemp(path.join(tmpdir(), 'gala-limits-out-'));
    try {
      await cp(FIXTURE, dir, { recursive: true });
      await edit(dir);
      const intake = await buildBuildInputFromRepository({
        repositoryDirectory: dir,
      }).then(
        () => 'accepts',
        () => 'refuses',
      );
      const result = await runBuild({
        repositoryDirectory: dir,
        outputDirectory: path.join(out, 'output'),
        workDirectory: path.join(out, 'work'),
      });
      assert.deepEqual(
        {
          intake,
          resultCode: result.resultCode,
          codes: result.findings.map((finding) => finding.code),
        },
        expected,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(out, { recursive: true, force: true });
    }
  });
}
