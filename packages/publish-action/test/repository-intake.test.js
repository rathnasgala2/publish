/**
 * Unit coverage for `normalize/repository-intake.js`'s fail-closed
 * behavior: every documented scope reduction and every schema-validation
 * failure path is exercised against a mutated copy of the fixture
 * repository, plus the happy path already covered end to end by
 * `test/e2e-npx-and-action.test.js`.
 *
 * @module
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import './stub-sharing-fetch.js';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { ACTIVE_DIGEST_PROFILES } from '@rathnasgala2/schemas/digest-profiles';

import { runAction } from '../src/action/run.js';
import { runBuild } from '../src/commands/build.js';
import { runValidate } from '../src/commands/validate.js';
import {
  RepositoryIntakeError,
  buildBuildInputFromRepository,
  resolveRepositoryIdentity,
} from '../src/normalize/repository-intake.js';
import {
  ADAPTER_ARTIFACT_CATALOG,
  ADAPTER_PACKAGES,
} from '../src/adapter-artifact-catalog.js';
import {
  resolveBuildEpoch,
  resolveSourceRevision,
} from '../src/normalize/source-revision.js';
import { SchemaValidationError } from '../src/schema.js';
import { currentRenderPolicyIdentity } from '../src/template-bridge.js';
import { destinationCapabilitiesFromLock } from '../src/normalize/destination-capabilities.js';
import { audioBytes } from './audio-bytes.js';
import { imageBytes, sizedImageBytes } from './image-bytes.js';
import { pdfBytes } from './pdf-bytes.js';

const FIXTURE_REPOSITORY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/minimal-repository',
);

/**
 * @returns {Promise<{dir: string, cleanup: () => Promise<void>}>} a fresh
 *   mutable copy of the fixture repository
 */
async function mutableFixtureCopy() {
  const dir = await mkdtemp(path.join(tmpdir(), 'gala-repo-intake-'));
  await cp(FIXTURE_REPOSITORY, dir, { recursive: true });
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * Assert `promise` rejects with a {@link RepositoryIntakeError} carrying at
 * least one finding with the named `code`.
 *
 * @param {Promise<unknown>} promise the candidate promise
 * @param {string} code the expected finding code
 * @returns {Promise<void>} resolves once asserted
 */
async function rejectsWithFindingCode(promise, code) {
  await assert.rejects(
    promise,
    (/** @type {RepositoryIntakeError} */ error) => {
      assert.ok(
        error instanceof RepositoryIntakeError,
        `expected a RepositoryIntakeError, got ${error}`,
      );
      assert.ok(
        error.findings.some((finding) => finding.code === code),
        `expected a finding with code ${code}, got ${JSON.stringify(error.findings)}`,
      );
      return true;
    },
  );
}

test('the fixture repository normalizes to a schema-valid build-input', async () => {
  const buildInput = await buildBuildInputFromRepository({
    repositoryDirectory: FIXTURE_REPOSITORY,
  });
  assert.equal(buildInput.schemaId, 'urn:gala:schema:build-input:2.0.0');
  assert.equal(
    /** @type {{content: unknown[]}} */ (buildInput).content.length,
    2,
  );
  assert.equal(
    /** @type {{modules: object}} */ (buildInput).modules &&
      Object.keys(buildInput.modules).length,
    0,
  );
  assert.deepEqual(
    /** @type {{placements: unknown[]}} */ (buildInput).placements,
    [],
  );
});

test('destinationCapabilities.adapter byte-equals each exact catalog adapter (DEC-097 sections 3 and 5)', async () => {
  for (const artifact of ADAPTER_ARTIFACT_CATALOG) {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const lockPath = path.join(dir, 'gala.lock.json');
      const lock = JSON.parse(await readFile(lockPath, 'utf8'));
      lock.publisher = lock.publisher.map((/** @type {any} */ row) =>
        Object.hasOwn(ADAPTER_PACKAGES, row.package)
          ? {
              package: artifact.package,
              version: artifact.version,
              integrity: artifact.integrity,
              registry: artifact.registry,
              contractVersion: artifact.contractVersion,
              compatibleWith: artifact.compatibleWith,
            }
          : row,
      );
      lock.lockDigest = /** @type {any} */ (ACTIVE_DIGEST_PROFILES.lock).digest(
        lock,
      );
      await writeFile(lockPath, JSON.stringify(lock, null, 2));
      const buildInput = /** @type {any} */ (
        await buildBuildInputFromRepository({ repositoryDirectory: dir })
      );
      const row = lock.publisher.find(
        (/** @type {any} */ entry) => entry.package === artifact.package,
      );
      assert.deepEqual(buildInput.destinationCapabilities.adapter, {
        adapterId: artifact.adapterId,
        adapterVersion: row.version,
        adapterDigest: row.integrity,
      });
      assert.equal(
        buildInput.destinationCapabilities.baseUrl,
        buildInput.publication.canonicalBase,
      );
      assert.equal(buildInput.baseUrl, buildInput.publication.canonicalBase);
      assert.match(
        buildInput.destinationCapabilities.capabilityDigest,
        /^sha256:[0-9a-f]{64}$/u,
      );
    } finally {
      await cleanup();
    }
  }
});

test('every member of the selected adapter row is bound to the closed catalog', async () => {
  for (const [member, tampered] of Object.entries({
    version: '9.9.9',
    integrity: `sha256:${'f'.repeat(64)}`,
    registry: 'https://registry.invalid/',
    contractVersion: '9.9.9',
    compatibleWith: '^9.9.9',
  })) {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const lockPath = path.join(dir, 'gala.lock.json');
      const lock = JSON.parse(await readFile(lockPath, 'utf8'));
      const row = lock.publisher.find((/** @type {any} */ candidate) =>
        Object.hasOwn(ADAPTER_PACKAGES, candidate.package),
      );
      row[member] = tampered;
      lock.lockDigest = /** @type {any} */ (ACTIVE_DIGEST_PROFILES.lock).digest(
        lock,
      );
      await writeFile(lockPath, JSON.stringify(lock, null, 2));

      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        /LOCK_ADAPTER_IDENTITY_INVALID/u,
      );
    } finally {
      await cleanup();
    }
  }
});

test('the lock schema rejects an extra selected-adapter member', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const lockPath = path.join(dir, 'gala.lock.json');
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    const row = lock.publisher.find((/** @type {any} */ candidate) =>
      Object.hasOwn(ADAPTER_PACKAGES, candidate.package),
    );
    row.unapproved = true;
    lock.lockDigest = /** @type {any} */ (ACTIVE_DIGEST_PROFILES.lock).digest(
      lock,
    );
    await writeFile(lockPath, JSON.stringify(lock, null, 2));

    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      SchemaValidationError,
    );
  } finally {
    await cleanup();
  }
});

test('a lock that selects two adapters, or none, is refused before a build-input exists', async () => {
  for (const variant of ['two', 'none']) {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const lockPath = path.join(dir, 'gala.lock.json');
      const lock = JSON.parse(await readFile(lockPath, 'utf8'));
      const adapterRow = lock.publisher.find((/** @type {any} */ row) =>
        Object.hasOwn(ADAPTER_PACKAGES, row.package),
      );
      lock.publisher = lock.publisher.filter(
        (/** @type {any} */ row) => row !== adapterRow,
      );
      if (variant === 'two') {
        lock.publisher.push(adapterRow, {
          ...adapterRow,
          package: '@rathnasgala2/adapter-do-spaces',
        });
      }
      await writeFile(lockPath, JSON.stringify(lock, null, 2));
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        (/** @type {Error} */ error) => {
          // The lock schema itself pins exactly four publisher rows, so the
          // schema refusal is reached first; either way no build-input with
          // an invented adapter identity is produced.
          assert.ok(
            error instanceof SchemaValidationError ||
              /LOCK_ADAPTER_SELECTION_INVALID/u.test(error.message),
            error.message,
          );
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  }
});

test('rejects a relative repositoryDirectory', async () => {
  await assert.rejects(
    buildBuildInputFromRepository({
      repositoryDirectory: 'test/fixtures/minimal-repository',
    }),
    RepositoryIntakeError,
  );
});

test('rejects invalid JSON in an authored document', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await writeFile(path.join(dir, 'gala/repository.json'), '{not valid json');
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      RepositoryIntakeError,
    );
  } finally {
    await cleanup();
  }
});

test('rejects an authored document that fails schema validation', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const repositoryPath = path.join(dir, 'gala/repository.json');
    const repository = JSON.parse(await readFile(repositoryPath, 'utf8'));
    delete repository.defaultLanguage;
    await writeFile(repositoryPath, JSON.stringify(repository));
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      SchemaValidationError,
    );
  } finally {
    await cleanup();
  }
});

test('rejects a repositoryId/publicationId mismatch between repository.json and publication.json', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const publicationPath = path.join(dir, 'gala/publication.json');
    const publication = JSON.parse(await readFile(publicationPath, 'utf8'));
    publication.id = '01912345-6789-7abc-89ab-0123456789ae';
    await writeFile(publicationPath, JSON.stringify(publication));
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'REPOSITORY_PUBLICATION_ID_MISMATCH',
    );
  } finally {
    await cleanup();
  }
});

test('rejects publication.json profile/footerCard as an unsupported scope reduction', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const publicationPath = path.join(dir, 'gala/publication.json');
    const publication = JSON.parse(await readFile(publicationPath, 'utf8'));
    publication.profile = { route: '/about', body: 'content/hello-world.md' };
    await writeFile(publicationPath, JSON.stringify(publication));
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'PUBLICATION_PROFILE_OR_FOOTER_CARD_UNSUPPORTED',
    );
  } finally {
    await cleanup();
  }
});

test('rejects an author reference not present in publication.json (author membership check)', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const contentPath = path.join(dir, 'content/hello-world.md');
    const text = await readFile(contentPath, 'utf8');
    await writeFile(
      contentPath,
      text.replace(
        '01912345-6789-7abc-89ab-0123456789ac',
        '01912345-6789-7abc-89ab-0123456789af',
      ),
    );
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'CONTENT_AUTHOR_UNKNOWN',
    );
  } finally {
    await cleanup();
  }
});

test('the About page is read from gala/theme-pages/about.md as a content document', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const { buildInput } = await buildWithWarnings(dir);
    const about = recordOf(buildInput, 'gala/theme-pages/about.md');
    assert.equal(about.frontmatter.kind, 'page');
    assert.equal(about.frontmatter.slug, 'about');
    assert.equal(about.sourcePath, 'gala/theme-pages/about.md');
    assert.match(about.sourceDigest, /^sha256:[0-9a-f]{64}$/u);
    assert.equal(about.bodyMediaType, 'text/html');
  } finally {
    await cleanup();
  }
});

test('a repository with content/about.md and no theme-pages About fails closed with THEME_PAGE_MISSING', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await rename(
      path.join(dir, 'gala/theme-pages/about.md'),
      path.join(dir, 'content/about.md'),
    );
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    const finding = findings.find(({ code }) => code === 'THEME_PAGE_MISSING');
    assert.equal(finding?.location, 'gala/theme-pages/about.md');
    assert.equal(finding?.severity, 'SOURCE_ERROR');
    assert.match(finding?.recovery ?? '', /gala\/theme-pages\/about\.md/u);
    assert.equal(
      findings.some(({ code }) => code === 'REPOSITORY_CONTENT_EMPTY'),
      false,
    );
  } finally {
    await cleanup();
  }
});

test('a theme-pages About with an image gets media[] like a content document', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const photo = imageBytes('png', 'about-photo');
    await addFile(dir, 'assets/content/about-photo.png', photo);
    const aboutPath = path.join(dir, 'gala/theme-pages/about.md');
    await writeFile(
      aboutPath,
      `${await readFile(aboutPath, 'utf8')}\n![Team](assets/content/about-photo.png)\n`,
    );
    const { buildInput } = await buildWithWarnings(dir);
    const about = recordOf(buildInput, 'gala/theme-pages/about.md');
    assert.deepEqual(about.media, [
      {
        path: 'assets/content/about-photo.png',
        sourceDigest: digestOf(photo),
        mediaType: 'image/png',
        byteLength: photo.byteLength,
      },
    ]);
    assert.match(about.body, /<img /u);
  } finally {
    await cleanup();
  }
});

test('rejects a repository with no content files', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await rm(path.join(dir, 'content/hello-world.md'));
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'REPOSITORY_CONTENT_EMPTY',
    );
  } finally {
    await cleanup();
  }
});

test('rejects a content frontmatter fence that is never closed', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const contentPath = path.join(dir, 'content/hello-world.md');
    await writeFile(contentPath, '---\na: 1\n# no closing fence\n');
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'CONTENT_FRONTMATTER_FENCE_UNCLOSED',
    );
  } finally {
    await cleanup();
  }
});

test('rejects a content frontmatter block that uses a YAML anchor/alias', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const contentPath = path.join(dir, 'content/hello-world.md');
    const text = await readFile(contentPath, 'utf8');
    const withAlias = text.replace(
      'title: Hello World',
      'title: &t Hello World\naliasedTitle: *t',
    );
    await writeFile(contentPath, withAlias);
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'CONTENT_FRONTMATTER_PARSE_FAILED',
    );
  } finally {
    await cleanup();
  }
});

test('rejects a content frontmatter block with a duplicate key', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const contentPath = path.join(dir, 'content/hello-world.md');
    const text = await readFile(contentPath, 'utf8');
    const withDuplicate = text.replace(
      'title: Hello World',
      'title: Hello World\ntitle: Hello World Again',
    );
    await writeFile(contentPath, withDuplicate);
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'CONTENT_FRONTMATTER_PARSE_FAILED',
    );
  } finally {
    await cleanup();
  }
});

test('rejects appearance.json fontAssetRefs as an unsupported scope reduction', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const appearancePath = path.join(dir, 'gala/appearance.json');
    const appearance = JSON.parse(await readFile(appearancePath, 'utf8'));
    appearance.fontAssetRefs = ['content/hello-world.md'];
    await writeFile(appearancePath, JSON.stringify(appearance));
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'APPEARANCE_MEDIA_UNSUPPORTED',
    );
  } finally {
    await cleanup();
  }
});

test('resolveRepositoryIdentity: deterministic local stand-in when not running in Actions', () => {
  const first = resolveRepositoryIdentity('/some/repo', {});
  const second = resolveRepositoryIdentity('/some/repo', {});
  assert.deepEqual(first, second);
  assert.match(first.repositoryId, /^[1-9][0-9]{0,19}$/u);
  assert.match(first.repositoryOwnerId, /^[1-9][0-9]{0,19}$/u);
  const different = resolveRepositoryIdentity('/some/other-repo', {});
  assert.notEqual(different.repositoryId, first.repositoryId);
});

test('resolveRepositoryIdentity: real GitHub Actions environment facts are used verbatim when present', () => {
  const identity = resolveRepositoryIdentity('/some/repo', {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY_ID: '12345',
    GITHUB_REPOSITORY_OWNER_ID: '67890',
  });
  assert.deepEqual(identity, {
    repositoryId: '12345',
    repositoryOwnerId: '67890',
  });
});

test('resolveSourceRevision: falls back to a deterministic local stand-in outside a git working tree', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    // An empty environment, not the process's own: on a GitHub Actions runner
    // GITHUB_ACTIONS and GITHUB_SHA are set, and then the commit the runner
    // checked out is the revision, not the local stand-in this test is about.
    const first = await resolveSourceRevision(dir, {});
    const second = await resolveSourceRevision(dir, {});
    assert.equal(first, second);
    assert.match(first, /^sha256:[0-9a-f]{64}$/u);
  } finally {
    await cleanup();
  }
});

test('managed build identity uses the exact verified GitHub commit and commit epoch without a .git directory', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const env = {
      GITHUB_ACTIONS: 'true',
      GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
      GALA_BUILD_EPOCH: '2026-09-30T17:31:50.000Z',
    };
    assert.equal(
      await resolveSourceRevision(dir, env),
      'sha1:0123456789abcdef0123456789abcdef01234567',
    );
    assert.equal(await resolveBuildEpoch(dir, env), '2026-09-30T17:31:50.000Z');
  } finally {
    await cleanup();
  }
});

/**
 * @param {string} dir the mutable repository copy
 * @param {string} status the frontmatter status to write
 * @returns {Promise<void>} resolves once rewritten
 */
async function setHelloWorldStatus(dir, status) {
  const contentPath = path.join(dir, 'content/hello-world.md');
  const text = await readFile(contentPath, 'utf8');
  await writeFile(
    contentPath,
    text
      .replace('status: published', `status: ${status}`)
      .replace(/^publishedAt: .*\n/mu, ''),
  );
}

/**
 * @param {string} dir the repository directory
 * @param {boolean | undefined} includeDraftsAsUnlisted candidate-render policy
 * @returns {Promise<Record<string, unknown>[]>} the built content entries
 */
async function builtContent(dir, includeDraftsAsUnlisted) {
  const buildInput = await buildBuildInputFromRepository({
    repositoryDirectory: dir,
    ...(includeDraftsAsUnlisted === undefined
      ? {}
      : { includeDraftsAsUnlisted }),
  });
  return /** @type {Record<string, unknown>[]} */ (buildInput.content);
}

test('a translationOf document reaches the build-input and the input stays schema-valid', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addDocument(
      dir,
      'tamil.md',
      {
        id: '01912345-6789-7abc-89ab-0123456789b1',
        title: 'Oru pathivu',
        language: 'ta',
        slug: 'oru-pathivu',
        translationOf: 'a-post',
      },
      'Body\n',
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    const record = recordOf(buildInput, 'content/tamil.md');
    assert.equal(record.frontmatter.language, 'ta');
    assert.equal(record.frontmatter.translationOf, 'a-post');
    assert.equal(
      'translationOf' in
        recordOf(buildInput, 'content/hello-world.md').frontmatter,
      false,
    );
  } finally {
    await cleanup();
  }
});

test('publication listing, aiRights and performance reach the build input; absent stays absent; a deleteDate reaches the content record', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const plain = await buildWithPublication(dir, {});
    for (const key of ['listing', 'aiRights', 'performance']) {
      assert.equal(key in plain.publication, false, key);
    }
    const listing = { pageSize: 5 };
    const aiRights = { search: 'allow', training: 'block' };
    const performance = { budgets: { htmlBytes: 70000 } };
    const built = await buildWithPublication(dir, {
      listing,
      aiRights,
      performance,
    });
    assert.deepEqual(built.publication.listing, listing);
    assert.deepEqual(built.publication.aiRights, aiRights);
    assert.deepEqual(built.publication.performance, performance);

    await addDocument(
      dir,
      'old.md',
      {
        id: '01912345-6789-7abc-89ab-0123456789b2',
        title: 'Old',
        slug: 'old',
        deleteDate: '2026-12-31',
      },
      'Body\n',
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    assert.equal(
      recordOf(buildInput, 'content/old.md').frontmatter.deleteDate,
      '2026-12-31',
    );
    assert.equal(
      'deleteDate' in
        recordOf(buildInput, 'content/hello-world.md').frontmatter,
      false,
    );
  } finally {
    await cleanup();
  }
});

const FAQ_ITEMS = [
  { question: 'What is it?', answer: 'A thing.\nWith two lines.' },
  { question: 'Why?', answer: 'Because.' },
];

/**
 * @param {Record<string, unknown>} fields extra front matter
 * @returns {Promise<any>} the content record built for one extra post
 */
async function recordWith(fields) {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addDocument(
      dir,
      'extra.md',
      { id: '01912345-6789-7abc-89ab-0123456789c1', slug: 'extra', ...fields },
      'Body\n',
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    return recordOf(buildInput, 'content/extra.md');
  } finally {
    await cleanup();
  }
}

test('a post without summary or faq builds the same record shape as before', async () => {
  const plain = await recordWith({});
  assert.equal('summary' in plain.frontmatter, false);
  assert.equal('faq' in plain.frontmatter, false);
  const withEmpty = await recordWith({ deleteDate: undefined });
  assert.equal(JSON.stringify(withEmpty), JSON.stringify(plain));
});

test('a summary reaches the content record unchanged', async () => {
  const record = await recordWith({ summary: 'Short  summary, 100%.' });
  assert.equal(record.frontmatter.summary, 'Short  summary, 100%.');
  assert.equal('faq' in record.frontmatter, false);
});

test('a faq reaches the content record unchanged, in order', async () => {
  const record = await recordWith({ faq: FAQ_ITEMS });
  assert.deepEqual(record.frontmatter.faq, FAQ_ITEMS);
  assert.equal('summary' in record.frontmatter, false);
});

test('a summary and a faq together both reach the content record', async () => {
  const record = await recordWith({ summary: 'S', faq: FAQ_ITEMS });
  assert.equal(record.frontmatter.summary, 'S');
  assert.deepEqual(record.frontmatter.faq, FAQ_ITEMS);
});

for (const [name, fields] of /** @type {[string, any][]} */ ([
  ['a 501-character summary', { summary: 'a'.repeat(501) }],
  ['an empty faq', { faq: [] }],
  [
    'a 21-item faq',
    {
      faq: Array.from({ length: 21 }, () => ({ question: 'Q', answer: 'A' })),
    },
  ],
  ['a faq item with an extra member', { faq: [{ ...FAQ_ITEMS[0], x: 1 }] }],
])) {
  test(`${name} is refused by the schema, naming the file`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await addDocument(dir, 'bad.md', fields, 'Body\n');
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError);
          assert.equal(error.location, 'content/bad.md');
          assert.equal(
            error.schemaId,
            'urn:gala:schema:content-frontmatter:2.0.0',
          );
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

test('a draft is omitted from build-input in publish mode', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setHelloWorldStatus(dir, 'draft');
    // Only the About page is left in the build.
    const buildInput = await buildBuildInputFromRepository({
      repositoryDirectory: dir,
    });
    assert.deepEqual(contentPaths(buildInput), ['gala/theme-pages/about.md']);
  } finally {
    await cleanup();
  }
});

test('candidate mode admits a draft as unlisted', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setHelloWorldStatus(dir, 'draft');
    const content = await builtContent(dir, true);
    assert.equal(content.length, 2);
    const [entry] = /** @type {[{frontmatter: {status: string}}]} */ (
      /** @type {unknown} */ (content)
    );
    assert.equal(entry.frontmatter.status, 'unlisted');
  } finally {
    await cleanup();
  }
});

const STAGGERED_POST = {
  slug: 'later',
  id: '01912345-6789-7abc-89ab-0123456789b1',
  title: 'Later',
};

test('a draft carrying publishAfter is accepted and is not built in publish mode', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addDocument(
      dir,
      'later.md',
      {
        ...STAGGERED_POST,
        status: 'draft',
        publishedAt: undefined,
        publishAfter: '2026-11-01',
      },
      'Body\n',
    );
    const { buildInput, warnings } = await buildWithWarnings(dir);
    assert.deepEqual(contentPaths(buildInput), [
      'content/hello-world.md',
      'gala/theme-pages/about.md',
    ]);
    assert.deepEqual(warnings, []);
    // The same draft makes validate succeed too: intake, not the build, is
    // where a schema refusal would have failed the whole site publish.
    const validated = await runValidate({ repositoryDirectory: dir });
    assert.equal(validated.resultCode, 'SUCCESS');
    assert.deepEqual(validated.findings, []);
  } finally {
    await cleanup();
  }
});

test('candidate mode admits a draft carrying publishAfter as unlisted without the member', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addDocument(
      dir,
      'later.md',
      {
        ...STAGGERED_POST,
        status: 'draft',
        publishedAt: undefined,
        publishAfter: '2026-11-01',
      },
      'Body\n',
    );
    const { buildInput } = await buildWithWarnings(dir, true);
    const { frontmatter } = recordOf(buildInput, 'content/later.md');
    assert.equal(frontmatter.status, 'unlisted');
    assert.equal('publishAfter' in frontmatter, false);
  } finally {
    await cleanup();
  }
});

test('a published post still carrying publishAfter builds exactly like one without it', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  const work = await mkdtemp(path.join(tmpdir(), 'gala-publish-after-'));
  try {
    await addDocument(dir, 'later.md', STAGGERED_POST, 'Body\n');
    const without = recordOf(
      (await buildWithWarnings(dir)).buildInput,
      'content/later.md',
    );
    await addDocument(
      dir,
      'later.md',
      { ...STAGGERED_POST, publishAfter: '2026-11-01' },
      'Body\n',
    );
    const { buildInput, warnings } = await buildWithWarnings(dir);
    const record = recordOf(buildInput, 'content/later.md');
    assert.deepEqual(warnings, []);
    assert.equal('publishAfter' in record.frontmatter, false);
    assert.deepEqual(record.frontmatter, without.frontmatter);

    // The whole pipeline: the template renders the post and the output carries
    // no trace of the member.
    const built = await runBuild({
      repositoryDirectory: dir,
      outputDirectory: path.join(work, 'output'),
      workDirectory: path.join(work, 'work'),
    });
    assert.equal(built.resultCode, 'SUCCESS', JSON.stringify(built.findings));
    assert.deepEqual(built.findings, []);
    const pages = await listFiles(path.join(work, 'output'));
    assert.ok(
      pages.some((file) => file.includes('later')),
      `expected a page for the post among ${pages.join(', ')}`,
    );
    for (const file of pages.filter((name) =>
      /\.(html|xml|json)$/u.test(name),
    )) {
      assert.equal(
        (await readFile(file, 'utf8')).includes('publishAfter'),
        false,
        file,
      );
    }
  } finally {
    await cleanup();
    await rm(work, { recursive: true, force: true });
  }
});

const MALFORMED_PUBLISH_AFTER = [
  ['a date without zero padding', '2026-1-5', 'SCHEMA_PATTERN_INVALID'],
  ['a timestamp', '2026-11-01T00:00:00.000Z', 'SCHEMA_PATTERN_INVALID'],
  ['a word', 'tomorrow', 'SCHEMA_PATTERN_INVALID'],
  ['a number', 20261101, 'SCHEMA_TYPE_INVALID'],
];

for (const [rule, value, code] of MALFORMED_PUBLISH_AFTER) {
  test(`publishAfter as ${rule} is refused by the schema, naming the file`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await addDocument(
        dir,
        'later.md',
        {
          ...STAGGERED_POST,
          status: 'draft',
          publishedAt: undefined,
          publishAfter: value,
        },
        'Body\n',
      );
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError);
          assert.equal(error.location, 'content/later.md');
          assert.equal(
            error.schemaId,
            'urn:gala:schema:content-frontmatter:2.0.0',
          );
          assert.ok(
            error.diagnostics.some(
              (diagnostic) =>
                diagnostic.code === code &&
                diagnostic.instancePointer === '/publishAfter',
            ),
            JSON.stringify(error.diagnostics),
          );
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

test('an archived entry is omitted even in candidate mode', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setHelloWorldStatus(dir, 'archived');
    const content = await builtContent(dir, true);
    assert.deepEqual(
      content.map((record) => record.sourcePath),
      ['gala/theme-pages/about.md'],
    );
  } finally {
    await cleanup();
  }
});

test('resolveSourceRevision ignores a malformed GITHUB_SHA and non-Actions env', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    assert.match(
      await resolveSourceRevision(dir, {
        GITHUB_ACTIONS: 'true',
        GITHUB_SHA: 'abc',
      }),
      /^sha256:/u,
    );
    assert.match(
      await resolveSourceRevision(dir, {
        GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
      }),
      /^sha256:/u,
    );
  } finally {
    await cleanup();
  }
});

test('resolveBuildEpoch ignores a malformed GALA_BUILD_EPOCH and non-Actions env', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const fallback = await resolveBuildEpoch(dir, {});
    assert.equal(
      await resolveBuildEpoch(dir, {
        GITHUB_ACTIONS: 'true',
        GALA_BUILD_EPOCH: 'yesterday',
      }),
      fallback,
    );
    assert.equal(
      await resolveBuildEpoch(dir, {
        GALA_BUILD_EPOCH: '2026-09-30T17:31:50.000Z',
      }),
      fallback,
    );
  } finally {
    await cleanup();
  }
});

const VALID_INTERACTIONS_CONFIG = {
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
};

/**
 * @param {string} dir a mutable fixture copy
 * @param {unknown} document the interactions.json content
 * @returns {Promise<void>} resolves once written
 */
async function writeInteractionsConfig(dir, document) {
  await mkdir(path.join(dir, 'gala/modules'), { recursive: true });
  await writeFile(
    path.join(dir, 'gala/modules/interactions.json'),
    typeof document === 'string' ? document : JSON.stringify(document),
  );
}

test('an absent interactions.json leaves modules empty', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: { GALA_API_ORIGIN: 'https://ignored.example' },
    })
  );
  assert.deepEqual(buildInput.modules, {});
});

test('a valid interactions.json sets modules.interactions with default origins', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await writeInteractionsConfig(dir, VALID_INTERACTIONS_CONFIG);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({
        repositoryDirectory: dir,
        env: {},
      })
    );
    assert.deepEqual(buildInput.modules, {
      interactions: {
        config: VALID_INTERACTIONS_CONFIG,
        apiOrigin: 'https://api.galascribe.com',
        appOrigin: 'https://app.galascribe.com',
      },
    });
  } finally {
    await cleanup();
  }
});

test('GALA_API_ORIGIN and GALA_APP_ORIGIN override the defaults, including http localhost', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await writeInteractionsConfig(dir, VALID_INTERACTIONS_CONFIG);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({
        repositoryDirectory: dir,
        env: {
          GALA_API_ORIGIN: 'http://localhost:8080',
          GALA_APP_ORIGIN: 'http://127.0.0.1:5173/',
        },
      })
    );
    assert.equal(
      buildInput.modules.interactions.apiOrigin,
      'http://localhost:8080',
    );
    assert.equal(
      buildInput.modules.interactions.appOrigin,
      'http://127.0.0.1:5173',
    );
  } finally {
    await cleanup();
  }
});

test('a non-https, non-localhost or non-bare origin is refused', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await writeInteractionsConfig(dir, VALID_INTERACTIONS_CONFIG);
    for (const bad of [
      'http://api.example.com',
      'http://localhost.evil.example',
      'ftp://api.example.com',
      'https://api.example.com/v1',
      'https://api.example.com?x=1',
      'https://user:pw@api.example.com',
      'not a url',
    ]) {
      await rejectsWithFindingCode(
        buildBuildInputFromRepository({
          repositoryDirectory: dir,
          env: { GALA_API_ORIGIN: bad },
        }),
        'INTERACTIONS_ORIGIN_INVALID',
      );
      await rejectsWithFindingCode(
        buildBuildInputFromRepository({
          repositoryDirectory: dir,
          env: { GALA_APP_ORIGIN: bad },
        }),
        'INTERACTIONS_ORIGIN_INVALID',
      );
    }
  } finally {
    await cleanup();
  }
});

test('an unparseable interactions.json is a build error naming the path', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await writeInteractionsConfig(dir, '{ not json');
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
      (/** @type {RepositoryIntakeError} */ error) => {
        assert.ok(error instanceof RepositoryIntakeError);
        assert.match(error.message, /gala\/modules\/interactions\.json/u);
        return true;
      },
    );
  } finally {
    await cleanup();
  }
});

/** @type {[string, (config: any) => void][]} */
const INVALID_INTERACTIONS_MUTATIONS = [
  ['unknown top-level property', (c) => (c.extra = true)],
  ['reserved key "like"', (c) => (c.reactions.definitions[0].key = 'like')],
  ['key pattern', (c) => (c.reactions.definitions[0].key = 'Not Valid')],
  [
    'emoji outside the approved list',
    (c) => (c.reactions.definitions[0].visual.token = '🦄'),
  ],
  [
    'label longer than 32 characters',
    (c) => (c.reactions.definitions[0].label = 'x'.repeat(33)),
  ],
  ['order out of range', (c) => (c.reactions.definitions[0].order = 17)],
  ['maxDepth above 4', (c) => (c.comments.maxDepth = 5)],
  ['maxDepth below 1', (c) => (c.comments.maxDepth = 0)],
  [
    'more than 16 definitions',
    (c) => {
      c.reactions.definitions = Array.from({ length: 17 }, (_, i) => ({
        key: `reaction-${i}`,
        label: `R${i}`,
        visual: { kind: 'emoji', token: '👍' },
        order: (i % 16) + 1,
        enabled: true,
      }));
    },
  ],
  [
    'missing publicCounts',
    (c) => {
      delete c.publicCounts;
    },
  ],
  ['wrong schemaVersion', (c) => (c.schemaVersion = '1.0.0')],
];

for (const [rule, mutate] of INVALID_INTERACTIONS_MUTATIONS) {
  test(`interactions.json violating "${rule}" is a build error naming the file`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const config = structuredClone(VALID_INTERACTIONS_CONFIG);
      mutate(config);
      await writeInteractionsConfig(dir, config);
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError);
          assert.equal(error.location, 'gala/modules/interactions.json');
          assert.equal(
            error.schemaId,
            'urn:gala:schema:interactions-config:2.0.0',
          );
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

test('duplicate reaction keys and duplicate orders are refused', async () => {
  for (const field of ['key', 'order']) {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const config = /** @type {any} */ (
        structuredClone(VALID_INTERACTIONS_CONFIG)
      );
      config.reactions.definitions.push({
        ...config.reactions.definitions[0],
        ...(field === 'key' ? { order: 2 } : { key: 'other' }),
      });
      await writeInteractionsConfig(dir, config);
      await rejectsWithFindingCode(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
        'INTERACTIONS_REACTION_DUPLICATE',
      );
    } finally {
      await cleanup();
    }
  }
});

// --- content media, attribution and Prism editions --------------------------

const AUTHOR_ID = '01912345-6789-7abc-89ab-0123456789ac';
const GENERATION_ID = '01912345-6789-7abc-89ab-0123456789c0';

/**
 * @param {Buffer | string} bytes content
 * @returns {string} its `sha256:` digest
 */
function digestOf(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * A complete content document: valid front matter (overridden by `fields`)
 * and `body`, exactly as it is laid out on disk.
 *
 * @param {Record<string, unknown>} fields front matter overrides
 * @param {string} body everything after the closing fence line
 * @returns {string} the document text
 */
function contentDocument(fields, body) {
  const frontmatter = {
    schemaId: 'urn:gala:schema:content-frontmatter:2.0.0',
    schemaVersion: '2.0.0',
    id: '01912345-6789-7abc-89ab-0123456789b0',
    kind: 'article',
    title: 'A post',
    language: 'en-US',
    authors: [AUTHOR_ID],
    tags: [],
    status: 'published',
    createdAt: '2026-09-15T00:00:00.000Z',
    publishedAt: '2026-09-15T00:00:00.000Z',
    slug: 'a-post',
    redirects: [],
    extensions: {},
    ...fields,
  };
  return `---\n${YAML.stringify(frontmatter)}---\n${body}`;
}

/**
 * @param {string} dir the mutable repository copy
 * @param {string} name file name under content/
 * @param {Record<string, unknown>} fields front matter overrides
 * @param {string} body everything after the closing fence line
 * @returns {Promise<void>} resolves once written
 */
async function addDocument(dir, name, fields, body) {
  await writeFile(
    path.join(dir, 'content', name),
    contentDocument(fields, body),
  );
}

/**
 * @param {string} directory a directory to walk
 * @returns {Promise<string[]>} the absolute path of every regular file below it
 */
async function listFiles(directory) {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/**
 * @param {string} dir the mutable repository copy
 * @param {string} relativePath repository-relative file path
 * @param {Buffer | string} bytes the file content
 * @returns {Promise<void>} resolves once written
 */
async function addFile(dir, relativePath, bytes) {
  await mkdir(path.dirname(path.join(dir, relativePath)), { recursive: true });
  await writeFile(path.join(dir, relativePath), bytes);
}

/**
 * @param {string} dir the mutable repository copy
 * @param {string[]} roots the `assetRoots` paths to declare
 * @returns {Promise<void>} resolves once gala/repository.json is rewritten
 */
async function declareAssetRoots(dir, roots) {
  const file = path.join(dir, 'gala/repository.json');
  const repository = JSON.parse(await readFile(file, 'utf8'));
  repository.assetRoots = roots.map((root) => ({ path: root }));
  await writeFile(file, JSON.stringify(repository));
}

/**
 * @param {string} dir the mutable repository copy
 * @param {Record<string, unknown>} fields appearance.json fields to set
 * @returns {Promise<void>} resolves once rewritten
 */
async function setAppearance(dir, fields) {
  const file = path.join(dir, 'gala/appearance.json');
  const appearance = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...appearance, ...fields }));
}

/**
 * Build with a warnings collector.
 *
 * @param {string} dir the repository directory
 * @param {boolean} [includeDraftsAsUnlisted] candidate-render policy
 * @returns {Promise<{buildInput: any, warnings: import('../src/types.js').PublishActionFinding[]}>} the build input and its warnings
 */
async function buildWithWarnings(dir, includeDraftsAsUnlisted = false) {
  /** @type {import('../src/types.js').PublishActionFinding[]} */
  const warnings = [];
  const buildInput = await buildBuildInputFromRepository({
    repositoryDirectory: dir,
    includeDraftsAsUnlisted,
    warnings,
  });
  return { buildInput, warnings };
}

/**
 * @param {Promise<unknown>} promise the candidate promise
 * @returns {Promise<import('../src/types.js').PublishActionFinding[]>} the findings of the intake error it rejects with
 */
async function intakeFindings(promise) {
  /** @type {import('../src/types.js').PublishActionFinding[]} */
  let findings = [];
  await assert.rejects(
    promise,
    (/** @type {RepositoryIntakeError} */ error) => {
      assert.ok(error instanceof RepositoryIntakeError, String(error));
      findings = [...error.findings];
      return true;
    },
  );
  return findings;
}

/**
 * @param {any} buildInput the build input
 * @param {string} sourcePath a document's repository path
 * @returns {any} that document's content record
 */
function recordOf(buildInput, sourcePath) {
  return buildInput.content.find(
    (/** @type {any} */ record) => record.sourcePath === sourcePath,
  );
}

test('a repository without images, a hero, attribution or editions builds the same input shape as before', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
    })
  );
  assert.equal('assets' in buildInput, false);
  assert.equal('attribution' in buildInput.appearance, false);
  assert.equal('media' in buildInput.content[0], false);
  assert.equal('hero' in buildInput.content[0].frontmatter, false);
  assert.equal('edition' in buildInput.content[0].frontmatter, false);
  assert.deepEqual(Object.keys(buildInput.content[0].frontmatter), [
    'id',
    'kind',
    'title',
    'language',
    'authorIds',
    'tags',
    'status',
    'createdAt',
    'publishedAt',
    'slug',
    'redirects',
  ]);
  assert.deepEqual(Object.keys(buildInput.content[0]), [
    'frontmatter',
    'body',
    'bodyMediaType',
    'bodyDigest',
    'renderPolicy',
    'sourcePath',
    'sourceRevision',
    'sourceDigest',
    'resolvedAuthorIds',
  ]);
});

test('a body image becomes an entry of its document media[] with the digest, type and size of its bytes', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const photo = imageBytes('png', 'photo');
    const diagram = imageBytes('webp', 'diagram');
    await addFile(dir, 'assets/content/photo.png', photo);
    await addFile(dir, 'assets/content/diagram.webp', diagram);
    await addDocument(
      dir,
      'one.md',
      { slug: 'one', id: '01912345-6789-7abc-89ab-0123456789b1' },
      'Text\n\n![First](assets/content/photo.png)\n\n![Again](assets/content/photo.png)\n\n![Diagram](assets/content/diagram.webp)\n',
    );
    await addDocument(
      dir,
      'two.md',
      { slug: 'two', id: '01912345-6789-7abc-89ab-0123456789b2' },
      '![Second](assets/content/photo.png "with a title")\n',
    );
    const { buildInput } = await buildWithWarnings(dir);
    assert.equal('assets' in buildInput, false);
    assert.deepEqual(recordOf(buildInput, 'content/one.md').media, [
      {
        path: 'assets/content/diagram.webp',
        sourceDigest: digestOf(diagram),
        mediaType: 'image/webp',
        byteLength: diagram.byteLength,
      },
      {
        path: 'assets/content/photo.png',
        sourceDigest: digestOf(photo),
        mediaType: 'image/png',
        byteLength: photo.byteLength,
      },
    ]);
    assert.deepEqual(recordOf(buildInput, 'content/two.md').media, [
      {
        path: 'assets/content/photo.png',
        sourceDigest: digestOf(photo),
        mediaType: 'image/png',
        byteLength: photo.byteLength,
      },
    ]);
    assert.equal(
      'media' in recordOf(buildInput, 'content/hello-world.md'),
      false,
    );
    // The body keeps the reference exactly as written: the renderer resolves
    // an <img src> against media[] by the same rule intake used.
    assert.match(
      recordOf(buildInput, 'content/one.md').body,
      /<img src="assets\/content\/photo\.png" alt="First" \/>/u,
    );
  } finally {
    await cleanup();
  }
});

test('an image is found by the path the renderer resolves its src to', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const spaced = imageBytes('jpeg', 'spaced');
    await addFile(dir, 'assets/my pic.jpg', spaced);
    await addDocument(
      dir,
      'spelled.md',
      { slug: 'spelled', id: '01912345-6789-7abc-89ab-0123456789b1' },
      [
        '![a](assets/my%20pic.jpg)',
        '![b](<assets/my pic.jpg>)',
        '![c](./assets/my%20pic.jpg)',
        '![d](/assets/my%20pic.jpg)',
        '',
      ].join('\n'),
    );
    const { buildInput } = await buildWithWarnings(dir);
    assert.deepEqual(recordOf(buildInput, 'content/spelled.md').media, [
      {
        path: 'assets/my pic.jpg',
        sourceDigest: digestOf(spaced),
        mediaType: 'image/jpeg',
        byteLength: spaced.byteLength,
      },
    ]);
  } finally {
    await cleanup();
  }
});

test('a hero is admitted: it becomes frontmatter.hero and is not listed in media[]', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const hero = imageBytes('jpeg', 'hero');
    await addFile(dir, 'assets/hero.jpg', hero);
    await addDocument(
      dir,
      'with-hero.md',
      {
        slug: 'with-hero',
        id: '01912345-6789-7abc-89ab-0123456789b1',
        hero: {
          path: 'assets/hero.jpg',
          alt: 'A lake at dawn',
          role: 'informative',
        },
      },
      'Body\n',
    );
    await addDocument(
      dir,
      'decorative.md',
      {
        slug: 'decorative',
        id: '01912345-6789-7abc-89ab-0123456789b2',
        hero: { path: 'assets/hero.jpg', alt: '', role: 'decorative' },
      },
      '![also in the body](assets/hero.jpg)\n',
    );
    const { buildInput } = await buildWithWarnings(dir);
    assert.deepEqual(
      recordOf(buildInput, 'content/with-hero.md').frontmatter.hero,
      {
        file: { path: 'assets/hero.jpg', sourceDigest: digestOf(hero) },
        alt: 'A lake at dawn',
        role: 'informative',
      },
    );
    assert.equal(
      'media' in recordOf(buildInput, 'content/with-hero.md'),
      false,
    );
    assert.deepEqual(
      recordOf(buildInput, 'content/decorative.md').frontmatter.hero,
      {
        file: { path: 'assets/hero.jpg', sourceDigest: digestOf(hero) },
        alt: '',
        role: 'decorative',
      },
    );
    assert.deepEqual(
      recordOf(buildInput, 'content/decorative.md').media.map(
        (/** @type {any} */ entry) => entry.path,
      ),
      ['assets/hero.jpg'],
    );
    assert.equal(
      'hero' in recordOf(buildInput, 'content/hello-world.md').frontmatter,
      false,
    );
  } finally {
    await cleanup();
  }
});

/**
 * @param {string} dir the mutable repository copy
 * @param {Record<string, unknown>} fields publication.json fields to set
 * @returns {Promise<void>} resolves once rewritten
 */
async function setPublication(dir, fields) {
  const file = path.join(dir, 'gala/publication.json');
  const publication = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...publication, ...fields }));
}

const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
  'utf8',
);

test('defaultImageRef, crawlers and socialLinks reach the build input; the default image is resolved like a body image', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const image = imageBytes('png', 'default-image');
    await addFile(dir, 'assets/default.png', image);
    await setPublication(dir, {
      defaultImageRef: 'assets/default.png',
      crawlers: { ai: 'block' },
      socialLinks: [
        { type: 'website', uri: 'https://example.invalid/' },
        { type: 'mastodon', uri: 'https://example.social/@jane' },
      ],
    });
    const { buildInput } = await buildWithWarnings(dir);
    assert.deepEqual(buildInput.publication.defaultImage, {
      path: 'assets/default.png',
      sourceDigest: digestOf(image),
    });
    assert.deepEqual(buildInput.publication.crawlers, { ai: 'block' });
    assert.equal(buildInput.publication.socialLinks.length, 2);
    assert.equal('defaultImageRef' in buildInput.publication, false);
  } finally {
    await cleanup();
  }
});

test('a publication without defaultImageRef or crawlers carries neither', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
    })
  );
  assert.equal('defaultImage' in buildInput.publication, false);
  assert.equal('crawlers' in buildInput.publication, false);
});

test('a missing default image is PUBLICATION_DEFAULT_IMAGE_MISSING naming publication.json', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await setPublication(dir, { defaultImageRef: 'assets/nope.png' });
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(findings[0]?.code, 'PUBLICATION_DEFAULT_IMAGE_MISSING');
    assert.equal(findings[0]?.severity, 'SOURCE_ERROR');
    assert.match(findings[0]?.detail ?? '', /gala\/publication\.json/u);
  } finally {
    await cleanup();
  }
});

test('an SVG default image is PUBLICATION_DEFAULT_IMAGE_UNSUPPORTED_TYPE; one outside an asset root is _UNRESOLVED', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/logo.svg', SVG_BYTES);
    await addFile(dir, 'stray.png', imageBytes('png'));
    await setPublication(dir, { defaultImageRef: 'assets/logo.svg' });
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'PUBLICATION_DEFAULT_IMAGE_UNSUPPORTED_TYPE',
    );
    await setPublication(dir, { defaultImageRef: 'stray.png' });
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'PUBLICATION_DEFAULT_IMAGE_UNRESOLVED',
    );
  } finally {
    await cleanup();
  }
});

/**
 * @param {string} dir the mutable repository copy
 * @param {string} avatarRef the author's avatarRef
 * @returns {Promise<void>} resolves once rewritten
 */
async function setAuthorAvatar(dir, avatarRef) {
  const file = path.join(dir, 'gala/authors/jane-doe.json');
  const author = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...author, avatarRef }));
}

test('an author avatarRef reaches the build input as authors[].avatar, resolved like the default image', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const image = imageBytes('jpeg', 'author-photo');
    await addFile(dir, 'assets/authors/jane-1a2b3c4d.jpg', image);
    await setAuthorAvatar(dir, 'assets/authors/jane-1a2b3c4d.jpg');
    const { buildInput } = await buildWithWarnings(dir);
    assert.deepEqual(buildInput.authors[0].avatar, {
      path: 'assets/authors/jane-1a2b3c4d.jpg',
      sourceDigest: digestOf(image),
    });
    assert.equal('avatarRef' in buildInput.authors[0], false);
  } finally {
    await cleanup();
  }
});

test('an author without avatarRef carries no avatar', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
    })
  );
  assert.equal('avatar' in buildInput.authors[0], false);
});

test('a missing author photo is AUTHOR_AVATAR_MISSING naming the author file', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await setAuthorAvatar(dir, 'assets/authors/nope.jpg');
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(findings[0]?.code, 'AUTHOR_AVATAR_MISSING');
    assert.match(findings[0]?.detail ?? '', /gala\/authors\/jane-doe\.json/u);
  } finally {
    await cleanup();
  }
});

test('an SVG author photo is AUTHOR_AVATAR_UNSUPPORTED_TYPE; outside an asset root, a path escape and a symlink are refused', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  const outside = await mkdtemp(path.join(tmpdir(), 'gala-avatar-outside-'));
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/me.svg', SVG_BYTES);
    await addFile(dir, 'stray.png', imageBytes('png'));
    await writeFile(path.join(outside, 'x.png'), imageBytes('png'));
    await mkdir(path.join(dir, 'assets'), { recursive: true });
    await symlink(
      path.join(outside, 'x.png'),
      path.join(dir, 'assets/link.png'),
    );
    /** @type {Array<[string, string]>} */
    const cases = [
      ['assets/me.svg', 'AUTHOR_AVATAR_UNSUPPORTED_TYPE'],
      ['stray.png', 'AUTHOR_AVATAR_UNRESOLVED'],
      ['assets/link.png', 'AUTHOR_AVATAR_UNRESOLVED'],
    ];
    for (const [ref, code] of cases) {
      await setAuthorAvatar(dir, ref);
      await rejectsWithFindingCode(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        code,
      );
    }
    // A parent-directory escape is refused by the author schema or the
    // resolver; either way the build does not succeed.
    await setAuthorAvatar(dir, '../outside/x.png');
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
  } finally {
    await cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});

test('contactRef is still refused, with its own code', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setPublication(dir, { contactRef: 'gala/authors/jane-doe.json' });
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'PUBLICATION_CONTACT_UNSUPPORTED',
    );
  } finally {
    await cleanup();
  }
});

test('brandMark and wordmark resolve to appearance.brandMark and wordmark', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const mark = imageBytes('png', 'mark');
    const word = imageBytes('jpeg', 'word');
    await addFile(dir, 'assets/mark.png', mark);
    await addFile(dir, 'assets/word.jpg', word);
    await setAppearance(dir, {
      brandMark: 'assets/mark.png',
      wordmark: 'assets/word.jpg',
    });
    const { buildInput } = await buildWithWarnings(dir);
    assert.deepEqual(buildInput.appearance.brandMark, {
      path: 'assets/mark.png',
      sourceDigest: digestOf(mark),
    });
    assert.deepEqual(buildInput.appearance.wordmark, {
      path: 'assets/word.jpg',
      sourceDigest: digestOf(word),
    });
  } finally {
    await cleanup();
  }
});

test('a missing, SVG or out-of-root brand mark gets its own finding code', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/mark.svg', SVG_BYTES);
    await addFile(dir, 'stray.png', imageBytes('png'));
    /** @type {[string, string][]} */
    const cases = [
      ['assets/gone.png', 'APPEARANCE_BRAND_MARK_MISSING'],
      ['assets/mark.svg', 'APPEARANCE_BRAND_MARK_UNSUPPORTED_TYPE'],
      ['stray.png', 'APPEARANCE_BRAND_MARK_UNRESOLVED'],
    ];
    for (const [ref, code] of cases) {
      await setAppearance(dir, { brandMark: ref });
      await rejectsWithFindingCode(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        code,
      );
    }
    await setAppearance(dir, {
      brandMark: undefined,
      wordmark: 'assets/mark.svg',
    });
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'APPEARANCE_WORDMARK_UNSUPPORTED_TYPE',
    );
  } finally {
    await cleanup();
  }
});

test('socialImageRef resolves to frontmatter.socialImage; hero keeps resolving; seo passes through', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const social = imageBytes('png', 'social');
    const hero = imageBytes('jpeg', 'hero');
    await addFile(dir, 'assets/social.png', social);
    await addFile(dir, 'assets/hero.jpg', hero);
    await addDocument(
      dir,
      'social.md',
      {
        slug: 'social',
        id: '01912345-6789-7abc-89ab-0123456789b1',
        socialImageRef: 'assets/social.png',
        hero: { path: 'assets/hero.jpg', alt: 'A lake', role: 'informative' },
        seo: {
          title: 'Search title',
          description: 'Search description',
          canonicalUrl: 'https://elsewhere.example/post',
          noindex: true,
        },
      },
      'Body\n',
    );
    const { buildInput } = await buildWithWarnings(dir);
    const { frontmatter } = recordOf(buildInput, 'content/social.md');
    assert.deepEqual(frontmatter.socialImage, {
      path: 'assets/social.png',
      sourceDigest: digestOf(social),
    });
    assert.deepEqual(frontmatter.hero.file, {
      path: 'assets/hero.jpg',
      sourceDigest: digestOf(hero),
    });
    assert.deepEqual(frontmatter.seo, {
      title: 'Search title',
      description: 'Search description',
      canonicalUrl: 'https://elsewhere.example/post',
      noindex: true,
    });
    assert.equal('socialImageRef' in frontmatter, false);
  } finally {
    await cleanup();
  }
});

test('a missing or SVG socialImageRef gets CONTENT_SOCIAL_IMAGE_* findings naming the document; a draft is not looked at', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/social.svg', SVG_BYTES);
    const fields = {
      slug: 'social',
      id: '01912345-6789-7abc-89ab-0123456789b1',
    };
    await addDocument(
      dir,
      'social.md',
      { ...fields, socialImageRef: 'assets/gone.png' },
      'Body\n',
    );
    const missing = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(missing[0]?.code, 'CONTENT_SOCIAL_IMAGE_MISSING');
    assert.equal(missing[0]?.location, 'content/social.md');
    await addDocument(
      dir,
      'social.md',
      { ...fields, socialImageRef: 'assets/social.svg' },
      'Body\n',
    );
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'CONTENT_SOCIAL_IMAGE_UNSUPPORTED_TYPE',
    );
    await addDocument(
      dir,
      'social.md',
      {
        ...fields,
        status: 'draft',
        publishedAt: undefined,
        socialImageRef: 'assets/gone.png',
      },
      'Body\n',
    );
    const { buildInput } = await buildWithWarnings(dir);
    assert.equal(
      buildInput.content.some(
        (/** @type {any} */ c) => c.sourcePath === 'content/social.md',
      ),
      false,
    );
  } finally {
    await cleanup();
  }
});

test('an unusable image fails the build with MEDIA_REFERENCE_UNRESOLVED naming the document and the path', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'stray.png', imageBytes('png'));
    await addFile(dir, 'assets/vector.svg', '<svg></svg>');
    await addDocument(
      dir,
      'broken.md',
      { slug: 'broken', id: '01912345-6789-7abc-89ab-0123456789b1' },
      [
        '![missing](assets/missing.png)',
        '![stray](stray.png)',
        '![external](https://example.com/a.png)',
        '![empty]()',
        '![up](../assets/a.png)',
        '![query](assets/a.png?v=1)',
        '![vector](assets/vector.svg)',
        '![escaped](./assets/my%20pic.png)',
        '',
      ].join('\n'),
    );
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.ok(findings.length > 0);
    assert.ok(
      findings.every(
        (finding) => finding.code === 'MEDIA_REFERENCE_UNRESOLVED',
      ),
    );
    assert.deepEqual(
      findings.map((finding) => {
        const evidence = /** @type {any} */ (finding.evidence);
        return [evidence.reason, evidence.path];
      }),
      [
        ['FILE_MISSING', 'assets/missing.png'],
        ['OUTSIDE_ASSET_ROOTS', 'stray.png'],
        ['NO_SOURCE', null],
        ['NO_SOURCE', null],
        ['NOT_A_REPOSITORY_PATH', '../assets/a.png'],
        ['NOT_A_REPOSITORY_PATH', 'assets/a.png?v=1'],
        ['UNSUPPORTED_FORMAT', 'assets/vector.svg'],
        ['FILE_MISSING', './assets/my%20pic.png'],
      ],
    );
    for (const finding of findings) {
      assert.equal(finding.location, 'content/broken.md');
      assert.ok(finding.detail.startsWith('content/broken.md: '));
    }
    assert.match(
      findings[0]?.detail ?? '',
      /"assets\/missing\.png" does not exist/u,
    );
    assert.match(
      findings[7]?.detail ?? '',
      /"\.\/assets\/my%20pic\.png" \(the file "assets\/my pic\.png"\) does not exist/u,
    );
  } finally {
    await cleanup();
  }
});

test('with no declared asset root every image is refused', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(dir, 'assets/pic.png', imageBytes('png'));
    await addDocument(
      dir,
      'pic.md',
      { slug: 'pic', id: '01912345-6789-7abc-89ab-0123456789b1' },
      '![pic](assets/pic.png)\n',
    );
    const [finding] = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(finding?.code, 'MEDIA_REFERENCE_UNRESOLVED');
    assert.equal(
      /** @type {Record<string, unknown>} */ (finding?.evidence ?? {}).reason,
      'OUTSIDE_ASSET_ROOTS',
    );
    assert.match(finding?.detail ?? '', /none are declared/u);
  } finally {
    await cleanup();
  }
});

test('a hero whose file is missing, external or not an image fails the build', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/notes.txt', 'not an image');
    for (const [heroPath, reason] of [
      ['assets/gone.jpg', 'FILE_MISSING'],
      ['https://example.com/hero.jpg', 'EXTERNAL_ADDRESS'],
      ['assets/notes.txt', 'UNSUPPORTED_FORMAT'],
    ]) {
      await addDocument(
        dir,
        'hero.md',
        {
          slug: 'hero',
          id: '01912345-6789-7abc-89ab-0123456789b1',
          hero: { path: heroPath, alt: 'A hero', role: 'informative' },
        },
        'Body\n',
      );
      const [finding] = await intakeFindings(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
      );
      assert.equal(finding?.code, 'MEDIA_REFERENCE_UNRESOLVED');
      assert.deepEqual(finding?.evidence, {
        document: 'content/hero.md',
        path: heroPath,
        origin: 'hero',
        reason,
      });
      assert.match(
        finding?.detail ?? '',
        /^content\/hero\.md: the hero image /u,
      );
    }
  } finally {
    await cleanup();
  }
});

test('an image over 10 MiB fails the build with MEDIA_LIMIT_EXCEEDED naming the document and the path', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/huge.png', imageBytes('png'));
    await truncate(path.join(dir, 'assets/huge.png'), 10 * 1024 * 1024 + 1);
    await addDocument(
      dir,
      'huge.md',
      { slug: 'huge', id: '01912345-6789-7abc-89ab-0123456789b1' },
      '![huge](assets/huge.png)\n',
    );
    const [finding] = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(finding?.code, 'MEDIA_LIMIT_EXCEEDED');
    assert.deepEqual(finding?.evidence, {
      limit: 'IMAGE_BYTES',
      document: 'content/huge.md',
      path: 'assets/huge.png',
      bytes: 10 * 1024 * 1024 + 1,
      max: 10 * 1024 * 1024,
    });
    assert.equal(finding?.location, 'content/huge.md');
  } finally {
    await cleanup();
  }
});

test('a body image over 5 MiB fails the build, because media[] cannot list it; as a hero the same file is accepted', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/large.jpg', imageBytes('jpeg'));
    const large = path.join(dir, 'assets/large.jpg');
    await truncate(large, 6 * 1024 * 1024);
    await addDocument(
      dir,
      'body.md',
      { slug: 'body', id: '01912345-6789-7abc-89ab-0123456789b1' },
      '![large](assets/large.jpg)\n',
    );
    const [finding] = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(finding?.code, 'MEDIA_LIMIT_EXCEEDED');
    assert.deepEqual(finding?.evidence, {
      limit: 'BODY_IMAGE_BYTES',
      document: 'content/body.md',
      path: 'assets/large.jpg',
      bytes: 6 * 1024 * 1024,
      max: 5 * 1024 * 1024,
    });

    await addDocument(
      dir,
      'body.md',
      {
        slug: 'body',
        id: '01912345-6789-7abc-89ab-0123456789b1',
        hero: {
          path: 'assets/large.jpg',
          alt: 'A large photo',
          role: 'informative',
        },
      },
      'No body image this time.\n',
    );
    const { buildInput } = await buildWithWarnings(dir);
    const record = recordOf(buildInput, 'content/body.md');
    assert.equal('media' in record, false);
    assert.equal(
      record.frontmatter.hero.file.sourceDigest,
      digestOf(await readFile(large)),
    );
  } finally {
    await cleanup();
  }
});

test('only documents that are part of the build are looked at for images', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addDocument(
      dir,
      'draft.md',
      {
        slug: 'draft',
        id: '01912345-6789-7abc-89ab-0123456789b1',
        status: 'draft',
        publishedAt: undefined,
        hero: { path: 'assets/nope.jpg', alt: 'x', role: 'informative' },
      },
      '![missing](assets/missing.png)\n',
    );
    await addDocument(
      dir,
      'archived.md',
      {
        slug: 'archived',
        id: '01912345-6789-7abc-89ab-0123456789b2',
        status: 'archived',
        publishedAt: undefined,
      },
      '![missing](assets/missing-too.png)\n',
    );
    // Publish mode: neither is built, so neither image is looked for.
    const { buildInput } = await buildWithWarnings(dir);
    assert.equal(
      buildInput.content.some((/** @type {any} */ record) => 'media' in record),
      false,
    );
    // Candidate mode builds the draft (as unlisted), so its images are required;
    // the archived document is still not built.
    const findings = await intakeFindings(
      buildBuildInputFromRepository({
        repositoryDirectory: dir,
        includeDraftsAsUnlisted: true,
      }),
    );
    assert.deepEqual(
      findings.map((finding) => /** @type {any} */ (finding.evidence).path),
      ['assets/missing.png', 'assets/nope.jpg'],
    );
  } finally {
    await cleanup();
  }
});

test('appearance.attribution is copied into the build-input appearance; absent stays absent', async () => {
  for (const attribution of [{ showMadeWith: false }, { showMadeWith: true }]) {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await setAppearance(dir, { attribution });
      const { buildInput } = await buildWithWarnings(dir);
      assert.deepEqual(buildInput.appearance.attribution, attribution);
    } finally {
      await cleanup();
    }
  }
  const { buildInput } = await buildWithWarnings(FIXTURE_REPOSITORY);
  assert.equal('attribution' in buildInput.appearance, false);
});

test('appearance.mediaColor is copied into the build-input appearance; absent stays absent', async () => {
  for (const mediaColor of ['original', 'theme']) {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await setAppearance(dir, { mediaColor });
      const { buildInput } = await buildWithWarnings(dir);
      assert.equal(buildInput.appearance.mediaColor, mediaColor);
    } finally {
      await cleanup();
    }
  }
  const { buildInput } = await buildWithWarnings(FIXTURE_REPOSITORY);
  assert.equal('mediaColor' in buildInput.appearance, false);
});

test('appearance.tokens reaches the build-input appearance: {} stays {}, a palette is copied, a malformed one is refused', async () => {
  const palette = {
    accent: { light: '#1d4ed8', dark: '#93c5fd' },
    canvas: { light: '#ffffff', dark: '#0b1020' },
    text: { light: '#111827', dark: '#e5e7eb' },
  };
  for (const tokens of [{}, { accent: palette.accent }, palette]) {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await setAppearance(dir, { tokens });
      const { buildInput } = await buildWithWarnings(dir);
      assert.deepEqual(buildInput.appearance.tokens, tokens);
    } finally {
      await cleanup();
    }
  }
  const { buildInput } = await buildWithWarnings(FIXTURE_REPOSITORY);
  assert.deepEqual(buildInput.appearance.tokens, {});
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setAppearance(dir, {
      tokens: { accent: { light: '#1D4ED8', dark: '#93c5fd' } },
    });
    await assert.rejects(
      buildWithWarnings(dir),
      /SCHEMA_PATTERN_INVALID.*\/tokens\/accent\/light/su,
    );
  } finally {
    await cleanup();
  }
});

const ARTICLE_BODY = 'The original article.\n\nIt has two paragraphs.\n';

/**
 * Write the article `post.md` and an edition of it.
 *
 * @param {string} dir the mutable repository copy
 * @param {object} [options] what to vary
 * @param {string} [options.articleBody] the article text after the front matter
 * @param {string} [options.digestOfBody] the text the edition's `sourceDigest` is taken over
 * @param {Record<string, unknown>} [options.articleFields] article front matter overrides
 * @param {Record<string, unknown>} [options.editionFields] edition front matter overrides
 * @param {string} [options.editionBody] the edition text
 * @returns {Promise<void>} resolves once written
 */
async function addArticleWithEdition(
  dir,
  {
    articleBody = ARTICLE_BODY,
    digestOfBody = articleBody,
    articleFields = {},
    editionFields = {},
    editionBody = 'A shorter reading.\n',
  } = {},
) {
  await addDocument(
    dir,
    'post.md',
    {
      slug: 'post',
      title: 'The post',
      id: '01912345-6789-7abc-89ab-0123456789b1',
      ...articleFields,
    },
    articleBody,
  );
  // `post.edition.quick-read.md` sorts before `post.md`.
  await addDocument(
    dir,
    'post.edition.quick-read.md',
    {
      kind: 'edition',
      slug: 'post-quick-read',
      title: 'The post, quick read',
      id: '01912345-6789-7abc-89ab-0123456789b3',
      edition: {
        of: 'post',
        kind: 'QUICK_READ',
        sourceDigest: digestOf(digestOfBody),
        generation: {
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          generationId: GENERATION_ID,
        },
        approvedAt: '2026-09-16T00:00:00.000Z',
      },
      ...editionFields,
    },
    editionBody,
  );
}

/**
 * @param {any} buildInput the build input
 * @returns {string[]} the `sourcePath` of every content record
 */
function contentPaths(buildInput) {
  return buildInput.content.map(
    (/** @type {any} */ record) => record.sourcePath,
  );
}

test('an edition of an unchanged article is passed through with its front matter', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addArticleWithEdition(dir);
    const { buildInput, warnings } = await buildWithWarnings(dir);
    assert.deepEqual(warnings, []);
    assert.deepEqual(contentPaths(buildInput), [
      'content/hello-world.md',
      'content/post.edition.quick-read.md',
      'content/post.md',
      'gala/theme-pages/about.md',
    ]);
    const edition = buildInput.content[1].frontmatter;
    assert.equal(edition.kind, 'edition');
    assert.equal(edition.slug, 'post-quick-read');
    assert.deepEqual(edition.edition, {
      of: 'post',
      kind: 'QUICK_READ',
      sourceDigest: digestOf(ARTICLE_BODY),
      generation: {
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        generationId: GENERATION_ID,
      },
      approvedAt: '2026-09-16T00:00:00.000Z',
    });
    assert.equal('edition' in buildInput.content[2].frontmatter, false);
    assert.match(buildInput.content[1].body, /A shorter reading/u);
  } finally {
    await cleanup();
  }
});

test('the digest is over the exact text after the front matter, leading newlines included', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    // The renderer drops a body's leading empty lines; the digest does not.
    const body = '\n\nStarts with two empty lines.\n\n\n';
    await addArticleWithEdition(dir, { articleBody: body });
    const text = await readFile(path.join(dir, 'content/post.md'), 'utf8');
    // The rule, read the way the API reads a document: LF line endings, the
    // text after the first "\n---\n" that follows the opening fence.
    const afterFence = text.slice(
      text.indexOf('\n---\n', 3) + '\n---\n'.length,
    );
    assert.equal(afterFence, body);
    const { warnings } = await buildWithWarnings(dir);
    assert.deepEqual(warnings, []);

    // Trimming it the way the renderer does is a different digest.
    await addArticleWithEdition(dir, {
      articleBody: body,
      digestOfBody: body.trim(),
    });
    const stale = await buildWithWarnings(dir);
    assert.deepEqual(
      stale.warnings.map((warning) => warning.code),
      ['EDITION_STALE'],
    );
  } finally {
    await cleanup();
  }
});

test('an article with CRLF line endings in its body digests as LF', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addArticleWithEdition(dir, {
      articleBody: 'Line one\r\nLine two\r\n',
      digestOfBody: 'Line one\nLine two\n',
    });
    const { warnings } = await buildWithWarnings(dir);
    assert.deepEqual(warnings, []);
  } finally {
    await cleanup();
  }
});

test('changing only the article front matter does not make its edition stale; changing the body does', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addArticleWithEdition(dir, {
      articleFields: { title: 'A different title', tags: ['new-tag'] },
    });
    assert.deepEqual((await buildWithWarnings(dir)).warnings, []);

    await addArticleWithEdition(dir, {
      articleBody: `${ARTICLE_BODY}One more sentence.\n`,
      digestOfBody: ARTICLE_BODY,
    });
    const { buildInput, warnings } = await buildWithWarnings(dir);
    assert.deepEqual(contentPaths(buildInput), [
      'content/hello-world.md',
      'content/post.md',
      'gala/theme-pages/about.md',
    ]);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.code, 'EDITION_STALE');
    assert.equal(warnings[0]?.severity, 'WARNING');
    assert.equal(warnings[0]?.location, 'content/post.edition.quick-read.md');
    assert.equal('edition' in buildInput.content[1].frontmatter, false);
  } finally {
    await cleanup();
  }
});

test('the schema requires the sha256: spelling of an edition sourceDigest', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addArticleWithEdition(dir, {
      editionFields: {
        edition: {
          of: 'post',
          kind: 'QUICK_READ',
          sourceDigest: digestOf(ARTICLE_BODY).slice('sha256:'.length),
          generation: {
            provider: 'anthropic',
            model: 'claude-sonnet-5-5',
            generationId: GENERATION_ID,
          },
          approvedAt: '2026-09-16T00:00:00.000Z',
        },
      },
    });
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      (/** @type {SchemaValidationError} */ error) => {
        assert.ok(error instanceof SchemaValidationError);
        assert.equal(error.location, 'content/post.edition.quick-read.md');
        return true;
      },
    );
  } finally {
    await cleanup();
  }
});

test('an edition with no article, or whose article is not in the build, is dropped with EDITION_SOURCE_MISSING', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addArticleWithEdition(dir, {
      editionFields: {
        edition: {
          of: 'no-such-post',
          kind: 'QUICK_READ',
          sourceDigest: digestOf(ARTICLE_BODY),
          generation: {
            provider: 'anthropic',
            model: 'claude-sonnet-5-5',
            generationId: GENERATION_ID,
          },
          approvedAt: '2026-09-16T00:00:00.000Z',
        },
      },
    });
    const missing = await buildWithWarnings(dir);
    assert.deepEqual(contentPaths(missing.buildInput), [
      'content/hello-world.md',
      'content/post.md',
      'gala/theme-pages/about.md',
    ]);
    assert.deepEqual(
      missing.warnings.map((warning) => warning.code),
      ['EDITION_SOURCE_MISSING'],
    );
    assert.match(missing.warnings[0]?.detail ?? '', /"no-such-post"/u);

    // The article exists but is a draft: not built in publish mode, so its
    // edition is not published either. In candidate mode both are built.
    await addArticleWithEdition(dir, {
      articleFields: { status: 'draft', publishedAt: undefined },
    });
    const draft = await buildWithWarnings(dir);
    assert.deepEqual(contentPaths(draft.buildInput), [
      'content/hello-world.md',
      'gala/theme-pages/about.md',
    ]);
    assert.deepEqual(
      draft.warnings.map((warning) => warning.code),
      ['EDITION_SOURCE_MISSING'],
    );
    const candidate = await buildWithWarnings(dir, true);
    assert.deepEqual(candidate.warnings, []);
    assert.equal(candidate.buildInput.content.length, 4);
  } finally {
    await cleanup();
  }
});

test('a dropped edition is not checked for authors or images, a kept one is', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const unknownAuthor = '01912345-6789-7abc-89ab-0123456789af';
    const brokenImage = '![gone](assets/gone.png)\n';
    await addArticleWithEdition(dir, {
      articleBody: ARTICLE_BODY,
      digestOfBody: 'not the article text',
      editionFields: { authors: [unknownAuthor] },
      editionBody: brokenImage,
    });
    // Stale, so left out: the unknown author and the missing image are moot.
    const stale = await buildWithWarnings(dir);
    assert.deepEqual(
      stale.warnings.map((warning) => warning.code),
      ['EDITION_STALE'],
    );

    // Kept, so it is held to the same rules as any document.
    await addArticleWithEdition(dir, {
      editionFields: { authors: [unknownAuthor] },
    });
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'CONTENT_AUTHOR_UNKNOWN',
    );
    await addArticleWithEdition(dir, { editionBody: brokenImage });
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      'MEDIA_REFERENCE_UNRESOLVED',
    );
  } finally {
    await cleanup();
  }
});

test('a kept edition lists its own images in its media[]', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const chart = imageBytes('png', 'chart');
    await addFile(dir, 'assets/chart.png', chart);
    await addArticleWithEdition(dir, {
      editionBody: 'A shorter reading.\n\n![Chart](assets/chart.png)\n',
    });
    const { buildInput } = await buildWithWarnings(dir);
    assert.deepEqual(
      recordOf(buildInput, 'content/post.edition.quick-read.md').media,
      [
        {
          path: 'assets/chart.png',
          sourceDigest: digestOf(chart),
          mediaType: 'image/png',
          byteLength: chart.byteLength,
        },
      ],
    );
  } finally {
    await cleanup();
  }
});

test('warnings are optional: without a collector a dropped edition is simply left out', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addArticleWithEdition(dir, { digestOfBody: 'other text' });
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    assert.deepEqual(contentPaths(buildInput), [
      'content/hello-world.md',
      'content/post.md',
      'gala/theme-pages/about.md',
    ]);
  } finally {
    await cleanup();
  }
});

test('validate and build report a dropped edition as a warning on a successful result', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  const work = await mkdtemp(path.join(tmpdir(), 'gala-edition-envelope-'));
  try {
    await addArticleWithEdition(dir, { digestOfBody: 'other text' });
    const validated = await runValidate({ repositoryDirectory: dir });
    assert.equal(validated.resultCode, 'SUCCESS');
    assert.equal(validated.exitCode, 0);
    assert.deepEqual(
      validated.findings.map((finding) => [finding.code, finding.severity]),
      [['EDITION_STALE', 'WARNING']],
    );

    const built = await runBuild({
      repositoryDirectory: dir,
      outputDirectory: path.join(work, 'output'),
      workDirectory: path.join(work, 'work'),
    });
    assert.equal(built.resultCode, 'SUCCESS', JSON.stringify(built.findings));
    assert.equal(built.exitCode, 0);
    assert.deepEqual(
      built.findings.map((finding) => finding.code),
      ['EDITION_STALE'],
    );

    // A clean repository still reports nothing at all.
    const clean = await runValidate({
      repositoryDirectory: FIXTURE_REPOSITORY,
    });
    assert.deepEqual(clean.findings, []);
  } finally {
    await cleanup();
    await rm(work, { recursive: true, force: true });
  }
});

test('the Action keeps a dropped edition as a warning on its successful result', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  const work = await mkdtemp(path.join(tmpdir(), 'gala-edition-action-'));
  try {
    await addArticleWithEdition(dir, { digestOfBody: 'other text' });
    const destinationRoot = path.join(work, 'site');
    await mkdir(destinationRoot);
    const adapterConfigPath = path.join(work, 'adapter-config.json');
    await writeFile(
      adapterConfigPath,
      JSON.stringify({ root: destinationRoot }),
    );
    const githubOutputPath = path.join(work, 'github-output.txt');
    await writeFile(githubOutputPath, '');

    // The Action writes its result envelope to stdout as one JSON line.
    /** @type {string[]} */
    const written = [];
    const originalWrite = process.stdout.write;
    process.stdout.write = /** @type {typeof process.stdout.write} */ (
      (/** @type {string | Uint8Array} */ chunk) => {
        written.push(String(chunk));
        return true;
      }
    );
    /** @type {number} */
    let exitCode;
    try {
      exitCode = await runAction({
        ...process.env,
        'INPUT_REPOSITORY-DIRECTORY': dir,
        'INPUT_OUTPUT-DIRECTORY': path.join(work, 'output'),
        'INPUT_WORK-DIRECTORY': path.join(work, 'work'),
        INPUT_ADAPTER: 'local-directory',
        'INPUT_ADAPTER-CONFIG-PATH': adapterConfigPath,
        GITHUB_OUTPUT: githubOutputPath,
        GITHUB_ACTIONS: undefined,
      });
    } finally {
      process.stdout.write = originalWrite;
    }
    assert.equal(exitCode, 0, written.join(''));
    const envelope = JSON.parse(
      written.join('').trim().split('\n').at(-1) ?? '',
    );
    assert.equal(envelope.resultCode, 'SUCCESS');
    assert.equal(envelope.exitCode, 0);
    assert.deepEqual(
      envelope.findings.map(
        (/** @type {{code: string}} */ finding) => finding.code,
      ),
      ['EDITION_STALE'],
    );
  } finally {
    await cleanup();
    await rm(work, { recursive: true, force: true });
  }
});

const VALID_ANALYTICS_CONFIG = {
  schemaId: 'urn:gala:schema:analytics-config:2.0.0',
  schemaVersion: '2.0.0',
  provider: { kind: 'google-analytics-4', measurementId: 'G-ABC123XYZ' },
  consent: { policy: 'opt-in' },
};

/**
 * @param {string} dir a mutable fixture copy
 * @param {unknown} document the analytics.json content
 * @returns {Promise<void>} resolves once written
 */
async function writeAnalyticsConfig(dir, document) {
  await mkdir(path.join(dir, 'gala/modules'), { recursive: true });
  await writeFile(
    path.join(dir, 'gala/modules/analytics.json'),
    typeof document === 'string' ? document : JSON.stringify(document),
  );
}

test('an absent analytics.json leaves no modules.analytics member', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: {},
    })
  );
  assert.equal('analytics' in buildInput.modules, false);
});

test('a valid analytics.json sets modules.analytics.config', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await writeAnalyticsConfig(dir, VALID_ANALYTICS_CONFIG);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.deepEqual(buildInput.modules.analytics, {
      config: VALID_ANALYTICS_CONFIG,
    });
  } finally {
    await cleanup();
  }
});

/** @type {[string, (config: any) => void][]} */
const INVALID_ANALYTICS_MUTATIONS = [
  ['bad measurementId', (c) => (c.provider.measurementId = 'UA-123')],
  ['unknown top-level property', (c) => (c.extra = true)],
  ['unknown provider property', (c) => (c.provider.extra = true)],
  ['unknown consent policy', (c) => (c.consent.policy = 'always')],
];

for (const [rule, mutate] of INVALID_ANALYTICS_MUTATIONS) {
  test(`analytics.json violating "${rule}" is a build error naming the file`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const config = structuredClone(VALID_ANALYTICS_CONFIG);
      mutate(config);
      await writeAnalyticsConfig(dir, config);
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError);
          assert.equal(error.location, 'gala/modules/analytics.json');
          assert.equal(
            error.schemaId,
            'urn:gala:schema:analytics-config:2.0.0',
          );
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

// --- Reader extras (schemas 3.64.0) -------------------------------------------

const VALID_ADS_CONFIG = {
  schemaId: 'urn:gala:schema:ads-config:2.0.0',
  schemaVersion: '2.0.0',
  provider: 'google-adsense',
  publisherId: 'ca-pub-0000000000000000',
};

test('an absent ads.json leaves no modules.ads member', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: {},
    })
  );
  assert.equal('ads' in buildInput.modules, false);
});

test('a valid ads.json sets modules.ads.config and leaves analytics alone', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await mkdir(path.join(dir, 'gala/modules'), { recursive: true });
    await writeFile(
      path.join(dir, 'gala/modules/ads.json'),
      JSON.stringify(VALID_ADS_CONFIG),
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.deepEqual(buildInput.modules.ads, { config: VALID_ADS_CONFIG });
    assert.equal('analytics' in buildInput.modules, false);
  } finally {
    await cleanup();
  }
});

/** @type {[string, (config: any) => void][]} */
const INVALID_ADS_MUTATIONS = [
  ['bad publisherId', (c) => (c.publisherId = 'pub-123')],
  ['unknown provider', (c) => (c.provider = 'other')],
  ['unknown top-level property', (c) => (c.extra = true)],
];

for (const [rule, mutate] of INVALID_ADS_MUTATIONS) {
  test(`ads.json violating "${rule}" is a build error naming the file`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const config = structuredClone(VALID_ADS_CONFIG);
      mutate(config);
      await mkdir(path.join(dir, 'gala/modules'), { recursive: true });
      await writeFile(
        path.join(dir, 'gala/modules/ads.json'),
        JSON.stringify(config),
      );
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError);
          assert.equal(error.location, 'gala/modules/ads.json');
          assert.equal(error.schemaId, 'urn:gala:schema:ads-config:2.0.0');
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

const SOCIAL = {
  title: 'Share title',
  description: 'Share description.',
  shareUrl: 'https://example.invalid/elsewhere',
};
const EMBED = {
  url: 'https://widgets.example.invalid/chart',
  title: 'A chart',
  width: 640,
  height: 400,
};

test('a post without social or embed builds the same record as before', async () => {
  const plain = await recordWith({});
  assert.equal('social' in plain.frontmatter, false);
  assert.equal('embed' in plain.frontmatter, false);
});

test('social and embed reach the content record unchanged', async () => {
  const record = await recordWith({ social: SOCIAL, embed: EMBED });
  assert.deepEqual(record.frontmatter.social, SOCIAL);
  assert.deepEqual(record.frontmatter.embed, EMBED);
});

test('announcement is accepted in front matter and never reaches the build input', async () => {
  for (const announcement of ['eligible', 'suppressed']) {
    const record = await recordWith({ announcement });
    assert.equal('announcement' in record.frontmatter, false);
  }
});

for (const [name, fields] of /** @type {[string, any][]} */ ([
  ['an empty social object', { social: {} }],
  ['a social object with an extra member', { social: { ...SOCIAL, x: 1 } }],
  [
    'a cleartext social shareUrl',
    { social: { shareUrl: 'http://a.invalid/' } },
  ],
  ['an embed without a title', { embed: { url: EMBED.url } }],
  ['a cleartext embed url', { embed: { ...EMBED, url: 'http://a.invalid/' } }],
  ['an embed 50 pixels wide', { embed: { ...EMBED, width: 50 } }],
  ['an unknown announcement value', { announcement: 'maybe' }],
])) {
  test(`${name} is refused by the schema, naming the file`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await addDocument(dir, 'bad.md', fields, 'Body\n');
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError);
          assert.equal(error.location, 'content/bad.md');
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

test('publication.embeds reaches the build input unchanged, and is absent when not set', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const embeds = {
      allowedOrigins: [
        'https://widgets.example.invalid',
        'https://maps.example.invalid:8443',
      ],
    };
    const built = await buildWithPublication(dir, { embeds });
    assert.deepEqual(built.publication.embeds, embeds);
    const plain = await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: {},
    });
    assert.equal('embeds' in /** @type {any} */ (plain).publication, false);
  } finally {
    await cleanup();
  }
});

for (const [name, embeds] of /** @type {[string, any][]} */ ([
  ['an empty list', { allowedOrigins: [] }],
  [
    'a duplicate origin',
    { allowedOrigins: ['https://a.invalid', 'https://a.invalid'] },
  ],
  ['an origin with a path', { allowedOrigins: ['https://a.invalid/x'] }],
  ['a cleartext origin', { allowedOrigins: ['http://a.invalid'] }],
  ['an extra member', { allowedOrigins: ['https://a.invalid'], x: 1 }],
])) {
  test(`publication.embeds with ${name} is refused, naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await assertPublicationRefused(dir, { embeds });
    } finally {
      await cleanup();
    }
  });
}

test('a canonicalBase with a path keeps the path in baseUrl, builds at basePath "/", and the marker URL carries the path', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const base = 'https://example.com/blog/';
    const built = await buildWithPublication(dir, { canonicalBase: base });
    assert.equal(built.baseUrl, base);
    assert.equal(built.basePath, '/');
    assert.equal(built.destinationCapabilities.baseUrl, base);
    const lock = JSON.parse(
      await readFile(path.join(dir, 'gala.lock.json'), 'utf8'),
    );
    assert.equal(
      destinationCapabilitiesFromLock({ lock, baseUrl: built.baseUrl }).baseUrl,
      base,
    );
    // The adapter's marker read from this base is proved in
    // adapter-github-pages/test/public-base-path.test.js.
  } finally {
    await cleanup();
  }
});

const POLICY_TEXT = Object.freeze({
  terms: '# Terms\n\nBy reading this site you agree to these terms.\n',
  privacy: '# Privacy\n\nWe keep as little reader data as we can.\n',
});

/**
 * @returns {{terms: {title: string, body: string}, privacy: {title: string, body: string}}}
 *   a valid `publication.json` `policies` member
 */
function authoredPolicies() {
  return {
    terms: { title: 'Terms of use', body: 'gala/theme-pages/terms.md' },
    privacy: { title: 'Privacy notice', body: 'gala/theme-pages/privacy.md' },
  };
}

/**
 * Write both policy Markdown files at the paths `authoredPolicies` names.
 *
 * @param {string} dir the mutable repository copy
 * @returns {Promise<void>} resolves once written
 */
async function addPolicyFiles(dir) {
  await addFile(dir, 'gala/theme-pages/terms.md', POLICY_TEXT.terms);
  await addFile(dir, 'gala/theme-pages/privacy.md', POLICY_TEXT.privacy);
}

test('an absent publication.policies leaves no build-input.policies member', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: {},
    })
  );
  assert.equal('policies' in buildInput, false);
});

test('publication.policies renders both Markdown files into build-input.policies', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addPolicyFiles(dir);
    await setPublication(dir, { policies: authoredPolicies() });
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    const renderPolicy = await currentRenderPolicyIdentity();
    assert.deepEqual(Object.keys(buildInput.policies).sort(), [
      'privacy',
      'terms',
    ]);
    const expected = /** @type {const} */ ([
      [
        'terms',
        'Terms of use',
        'gala/theme-pages/terms.md',
        'agree to these terms',
      ],
      [
        'privacy',
        'Privacy notice',
        'gala/theme-pages/privacy.md',
        'as little reader data as we can',
      ],
    ]);
    for (const [key, title, sourcePath, sentence] of expected) {
      const page = buildInput.policies[key];
      assert.deepEqual(Object.keys(page).sort(), ['body', 'title']);
      assert.equal(page.title, title);
      assert.equal(page.body.sourcePath, sourcePath);
      assert.equal(page.body.bodyMediaType, 'text/html');
      assert.ok(page.body.body.length > 0);
      assert.ok(page.body.body.includes(sentence), page.body.body);
      assert.equal(
        page.body.sourceDigest,
        digestOf(Buffer.from(POLICY_TEXT[key], 'utf8')),
      );
      assert.match(page.body.bodyDigest, /^sha256:[0-9a-f]{64}$/u);
      assert.deepEqual(page.body.renderPolicy, renderPolicy);
    }
    // A policy page is not a content record.
    const contentPaths = buildInput.content.map(
      (/** @type {{sourcePath: string}} */ record) => record.sourcePath,
    );
    assert.deepEqual(contentPaths, [
      'content/hello-world.md',
      'gala/theme-pages/about.md',
    ]);
  } finally {
    await cleanup();
  }
});

test('a policy body that does not exist or is not a regular file is POLICY_BODY_MISSING naming the page', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(dir, 'gala/theme-pages/terms.md', POLICY_TEXT.terms);
    await setPublication(dir, { policies: authoredPolicies() });
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.code, 'POLICY_BODY_MISSING');
    assert.equal(findings[0]?.severity, 'SOURCE_ERROR');
    assert.equal(findings[0]?.location, 'gala/publication.json');
    assert.match(findings[0]?.detail ?? '', /policies\.privacy\.body/u);
    assert.deepEqual(findings[0]?.evidence, {
      policy: 'privacy',
      path: 'gala/theme-pages/privacy.md',
    });

    // A directory where the file should be is not a regular file either, and
    // both pages are reported together.
    await rm(path.join(dir, 'gala/theme-pages/terms.md'));
    await mkdir(path.join(dir, 'gala/theme-pages/terms.md'));
    const both = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    const codes = both.map((finding) => finding.code);
    assert.deepEqual(codes, ['POLICY_BODY_MISSING', 'POLICY_BODY_MISSING']);
  } finally {
    await cleanup();
  }
});

test('a policy body that is not a .md file is refused by the schema before intake reads it', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addPolicyFiles(dir);
    await addFile(dir, 'gala/theme-pages/terms.txt', POLICY_TEXT.terms);
    for (const body of [
      'gala/theme-pages/terms.txt',
      'gala/theme-pages/terms',
    ]) {
      const policies = authoredPolicies();
      policies.terms.body = body;
      await setPublication(dir, { policies });
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError, String(error));
          assert.equal(error.location, 'gala/publication.json');
          assert.equal(error.schemaId, 'urn:gala:schema:publication:2.0.0');
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    }
  } finally {
    await cleanup();
  }
});

test('a policy body that links to a file outside the repository is POLICY_BODY_UNSUPPORTED_TYPE', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  const outside = await mkdtemp(path.join(tmpdir(), 'gala-policy-outside-'));
  try {
    await addFile(dir, 'gala/theme-pages/terms.md', POLICY_TEXT.terms);
    await writeFile(path.join(outside, 'privacy.md'), POLICY_TEXT.privacy);
    await mkdir(path.join(dir, 'gala/theme-pages'), { recursive: true });
    await symlink(
      path.join(outside, 'privacy.md'),
      path.join(dir, 'gala/theme-pages/privacy.md'),
    );
    await setPublication(dir, { policies: authoredPolicies() });
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.code, 'POLICY_BODY_UNSUPPORTED_TYPE');
    assert.match(findings[0]?.detail ?? '', /is outside the repository/u);
    assert.deepEqual(findings[0]?.evidence, {
      policy: 'privacy',
      path: 'gala/theme-pages/privacy.md',
    });
  } finally {
    await cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});

test('a policy body that is a symbolic link inside the repository, or one that dangles, is POLICY_BODY_MISSING', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addPolicyFiles(dir);
    // terms.md becomes a link to an ordinary file inside the repository and
    // privacy.md a link to nothing; neither is the file itself.
    await rm(path.join(dir, 'gala/theme-pages/terms.md'));
    await addFile(dir, 'gala/theme-pages/real-terms.md', POLICY_TEXT.terms);
    await symlink('real-terms.md', path.join(dir, 'gala/theme-pages/terms.md'));
    await rm(path.join(dir, 'gala/theme-pages/privacy.md'));
    await symlink('absent.md', path.join(dir, 'gala/theme-pages/privacy.md'));
    await setPublication(dir, { policies: authoredPolicies() });
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(findings.length, 2);
    const [linked, dangling] = findings;
    assert.equal(linked?.code, 'POLICY_BODY_MISSING');
    assert.match(linked?.detail ?? '', /policies\.terms\.body/u);
    assert.match(linked?.detail ?? '', /is not a regular file/u);
    assert.equal(dangling?.code, 'POLICY_BODY_MISSING');
    assert.match(dangling?.detail ?? '', /policies\.privacy\.body/u);
    assert.match(dangling?.detail ?? '', /does not exist in the repository/u);
  } finally {
    await cleanup();
  }
});

const POLICY_BODY_LIMIT = 131072;

/**
 * Assert `findings` is exactly one refusal of the Terms page's Markdown file.
 *
 * @param {import('../src/types.js').PublishActionFinding[]} findings what intake reported
 * @param {string} code the expected finding code
 * @param {Record<string, unknown>} [extraEvidence] evidence beyond `policy` and `path`
 * @returns {void}
 */
function assertTermsBodyFinding(findings, code, extraEvidence = {}) {
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.code, code);
  assert.equal(findings[0]?.severity, 'SOURCE_ERROR');
  assert.equal(findings[0]?.location, 'gala/publication.json');
  assert.match(findings[0]?.detail ?? '', /policies\.terms\.body/u);
  assert.deepEqual(findings[0]?.evidence, {
    policy: 'terms',
    path: 'gala/theme-pages/terms.md',
    ...extraEvidence,
  });
}

test('a policy body over 131072 bytes is POLICY_BODY_TOO_LARGE; exactly 131072 bytes is accepted', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addPolicyFiles(dir);
    await setPublication(dir, { policies: authoredPolicies() });
    // The limit counts bytes, not characters: the second text is half as many
    // characters as the first but the same bytes.
    for (const text of [
      'x'.repeat(POLICY_BODY_LIMIT + 1),
      '\u00e9'.repeat(POLICY_BODY_LIMIT / 2 + 1),
    ]) {
      await addFile(dir, 'gala/theme-pages/terms.md', text);
      const findings = await intakeFindings(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
      );
      assertTermsBodyFinding(findings, 'POLICY_BODY_TOO_LARGE', {
        bytes: Buffer.byteLength(text, 'utf8'),
        maxBytes: POLICY_BODY_LIMIT,
      });
    }

    const atLimit = `${'x'.repeat(POLICY_BODY_LIMIT - 1)}\n`;
    assert.equal(Buffer.byteLength(atLimit, 'utf8'), POLICY_BODY_LIMIT);
    await addFile(dir, 'gala/theme-pages/terms.md', atLimit);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.equal(
      buildInput.policies.terms.body.sourceDigest,
      digestOf(Buffer.from(atLimit, 'utf8')),
    );
  } finally {
    await cleanup();
  }
});

test('an empty or whitespace-only policy body is POLICY_BODY_EMPTY', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addPolicyFiles(dir);
    await setPublication(dir, { policies: authoredPolicies() });
    for (const text of ['', '\n', ' \t \r\n\n  ']) {
      await addFile(dir, 'gala/theme-pages/terms.md', text);
      const findings = await intakeFindings(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
      );
      assertTermsBodyFinding(findings, 'POLICY_BODY_EMPTY');
    }

    // Both pages are reported together.
    await addFile(dir, 'gala/theme-pages/privacy.md', '\n');
    const both = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    const codes = both.map((finding) => finding.code);
    assert.deepEqual(codes, ['POLICY_BODY_EMPTY', 'POLICY_BODY_EMPTY']);
  } finally {
    await cleanup();
  }
});

test('a policy body whose rendered HTML has an image is POLICY_BODY_IMAGE_UNSUPPORTED', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addPolicyFiles(dir);
    for (const reference of [
      '![Our logo](assets/logo.png)',
      '![Remote](https://example.invalid/logo.png)',
    ]) {
      await addFile(
        dir,
        'gala/theme-pages/terms.md',
        `${POLICY_TEXT.terms}\n${reference}\n`,
      );
      await setPublication(dir, { policies: authoredPolicies() });
      const findings = await intakeFindings(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
      );
      assert.equal(findings.length, 1);
      assert.equal(findings[0]?.code, 'POLICY_BODY_IMAGE_UNSUPPORTED');
      assert.equal(findings[0]?.severity, 'SOURCE_ERROR');
      assert.equal(findings[0]?.location, 'gala/theme-pages/terms.md');
      assert.deepEqual(findings[0]?.evidence, {
        policy: 'terms',
        path: 'gala/theme-pages/terms.md',
        images: 1,
      });
    }
  } finally {
    await cleanup();
  }
});

/** @type {[string, (policies: any) => void][]} */
const INVALID_POLICIES_MUTATIONS = [
  [
    'unknown page',
    (policies) => (policies.imprint = { title: 'Imprint', body: 'imprint.md' }),
  ],
  ['unknown page member', (policies) => (policies.terms.extra = true)],
  ['missing privacy page', (policies) => delete policies.privacy],
  ['empty title', (policies) => (policies.terms.title = '')],
];

for (const [rule, mutate] of INVALID_POLICIES_MUTATIONS) {
  test(`publication.policies violating "${rule}" is a schema refusal naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await addPolicyFiles(dir);
      const policies = authoredPolicies();
      mutate(policies);
      await setPublication(dir, { policies });
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError);
          assert.equal(error.location, 'gala/publication.json');
          assert.equal(error.schemaId, 'urn:gala:schema:publication:2.0.0');
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

// --- Audience settings (schemas 3.22.0) -------------------------------------

/**
 * @param {string} dir the mutable repository copy
 * @param {Record<string, unknown>} fields publication.json fields to set
 * @returns {Promise<any>} the build input
 */
async function buildWithPublication(dir, fields) {
  await setPublication(dir, fields);
  return /** @type {any} */ (
    await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
  );
}

/**
 * Assert building with these `publication.json` fields is a schema refusal
 * naming publication.json.
 *
 * @param {string} dir the mutable repository copy
 * @param {Record<string, unknown>} fields publication.json fields to set
 * @returns {Promise<void>} resolves once asserted
 */
async function assertPublicationRefused(dir, fields) {
  await setPublication(dir, fields);
  await assert.rejects(
    buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    (/** @type {SchemaValidationError} */ error) => {
      assert.ok(error instanceof SchemaValidationError, String(error));
      assert.equal(error.location, 'gala/publication.json');
      assert.equal(error.schemaId, 'urn:gala:schema:publication:2.0.0');
      assert.ok(error.diagnostics.length > 0);
      return true;
    },
  );
}

test('a repository with no audience settings builds a publication with the platform default sharing and no newsletter or contactForm', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: {},
    })
  );
  for (const key of ['newsletter', 'contactForm']) {
    assert.equal(key in buildInput.publication, false, key);
  }
  assert.deepEqual(buildInput.publication.sharing, {
    targets: ['copy-link', 'x', 'bluesky', 'threads'],
    reddit: { community: 'Galascribe' },
    x: { via: 'galascribe' },
  });
  assert.deepEqual(buildInput.modules, {});
});

test('publication.sharing reaches the build input in its authored order, and an empty list stays empty', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const targets = ['x', 'copy-link', 'native', 'email'];
    const ordered = await buildWithPublication(dir, { sharing: { targets } });
    assert.deepEqual(ordered.publication.sharing, {
      targets,
      reddit: { community: 'Galascribe' },
      x: { via: 'galascribe' },
    });
    const none = await buildWithPublication(dir, { sharing: { targets: [] } });
    assert.deepEqual(none.publication.sharing, {
      targets: [],
      reddit: { community: 'Galascribe' },
      x: { via: 'galascribe' },
    });
    const withThreads = await buildWithPublication(dir, {
      sharing: { targets: ['threads', 'reddit', 'x'] },
    });
    assert.deepEqual(withThreads.publication.sharing.targets, [
      'threads',
      'reddit',
      'x',
    ]);
  } finally {
    await cleanup();
  }
});

const INVALID_SHARING = [
  ['an unknown target', { targets: ['copy-link', 'myspace'] }],
  ['a duplicate target', { targets: ['x', 'x'] }],
  [
    'more than eleven targets',
    { targets: Array.from({ length: 12 }, () => 'x') },
  ],
  ['a missing targets member', {}],
  ['a member other than targets', { targets: ['x'], order: 'alpha' }],
  ['targets that is not a list', { targets: 'x' }],
];

for (const [rule, sharing] of INVALID_SHARING) {
  test(`publication.sharing with ${rule} is a schema refusal naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await assertPublicationRefused(dir, { sharing });
    } finally {
      await cleanup();
    }
  });
}

const LINK_ACTION = Object.freeze({
  kind: 'link',
  heading: 'Work with us',
  label: 'Book a call',
  url: 'https://example.com/call',
});

test('a post without action builds the same record shape as before', async () => {
  const plain = await recordWith({});
  assert.equal('action' in plain.frontmatter, false);
});

test('a post action reaches the content record as authored, including kind none', async () => {
  for (const action of [LINK_ACTION, { kind: 'none' }, { kind: 'follow' }]) {
    const record = await recordWith({ action });
    assert.deepEqual(record.frontmatter.action, action);
  }
});

test('a post action with an unknown member is refused by the schema, naming the file', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addDocument(
      dir,
      'bad.md',
      { action: { kind: 'none', x: 1 } },
      'Body\n',
    );
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      (/** @type {SchemaValidationError} */ error) => {
        assert.ok(error instanceof SchemaValidationError);
        assert.equal(error.location, 'content/bad.md');
        return true;
      },
    );
  } finally {
    await cleanup();
  }
});

test('publication.postAction reaches the build input as authored, and is absent without it', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    assert.equal(
      'postAction' in (await buildWithPublication(dir, {})).publication,
      false,
    );
    for (const postAction of [
      LINK_ACTION,
      { kind: 'follow', text: 'Never miss a post.' },
      { kind: 'newsletter' },
    ]) {
      const buildInput = await buildWithPublication(dir, { postAction });
      assert.deepEqual(buildInput.publication.postAction, postAction);
    }
  } finally {
    await cleanup();
  }
});

test('publication.postAction with an unknown kind is a schema refusal naming publication.json', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await assertPublicationRefused(dir, { postAction: { kind: 'popup' } });
  } finally {
    await cleanup();
  }
});

test('follows.publicCount reaches the embedded interactions config', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const config = {
      ...VALID_INTERACTIONS_CONFIG,
      follows: { enabled: true, publicCount: true },
    };
    await writeInteractionsConfig(dir, config);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({
        repositoryDirectory: dir,
        env: {},
      })
    );
    assert.equal(
      buildInput.modules.interactions.config.follows.publicCount,
      true,
    );
  } finally {
    await cleanup();
  }
});

const LINK_NEWSLETTER = Object.freeze({
  url: 'https://news.example.invalid/',
  title: 'My newsletter',
  text: 'Letters from the author.',
});
const GALASCRIBE_NEWSLETTER = Object.freeze({
  mode: 'galascribe',
  title: 'Subscribe',
  text: 'New posts by email.',
  emailContent: 'full',
  replyToOwner: true,
});

test('publication.newsletter reaches the build input in link mode with or without mode, and in Galascribe mode', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    for (const newsletter of [
      LINK_NEWSLETTER,
      { mode: 'link', ...LINK_NEWSLETTER },
      GALASCRIBE_NEWSLETTER,
      { ...GALASCRIBE_NEWSLETTER, emailContent: 'card', replyToOwner: false },
    ]) {
      const buildInput = await buildWithPublication(dir, { newsletter });
      assert.deepEqual(buildInput.publication.newsletter, newsletter);
    }
  } finally {
    await cleanup();
  }
});

const INVALID_NEWSLETTERS = [
  [
    'both modes (a url on a Galascribe newsletter)',
    { ...GALASCRIBE_NEWSLETTER, url: LINK_NEWSLETTER.url },
  ],
  [
    'neither mode (no url and no mode)',
    { title: 'Subscribe', text: 'New posts.' },
  ],
  [
    'an unknown emailContent',
    { ...GALASCRIBE_NEWSLETTER, emailContent: 'summary' },
  ],
  [
    'a missing replyToOwner',
    { ...GALASCRIBE_NEWSLETTER, replyToOwner: undefined },
  ],
  [
    'a replyToOwner that is not a boolean',
    { ...GALASCRIBE_NEWSLETTER, replyToOwner: 'yes' },
  ],
  ['an unknown mode', { ...LINK_NEWSLETTER, mode: 'rss' }],
  [
    'a link without https',
    { ...LINK_NEWSLETTER, url: 'http://news.example.invalid/' },
  ],
  ['an unknown member', { ...GALASCRIBE_NEWSLETTER, extra: true }],
];

for (const [rule, newsletter] of INVALID_NEWSLETTERS) {
  test(`publication.newsletter with ${rule} is a schema refusal naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await assertPublicationRefused(dir, { newsletter });
    } finally {
      await cleanup();
    }
  });
}

const CONTACT_FORM = Object.freeze({
  enabled: true,
  fields: { website: true, phone: false },
});

const CONTACT_INTRO_TEXT = '# Contact\n\nWrite to **the author** any time.\n';

test('publication.contactForm without contact.md reaches the build input without an intro', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const buildInput = await buildWithPublication(dir, {
      contactForm: CONTACT_FORM,
    });
    assert.deepEqual(buildInput.publication.contactForm, CONTACT_FORM);
    assert.equal('intro' in buildInput.publication.contactForm, false);
    // The form is not a content record.
    assert.deepEqual(
      buildInput.content.map((/** @type {any} */ r) => r.sourcePath),
      ['content/hello-world.md', 'gala/theme-pages/about.md'],
    );
  } finally {
    await cleanup();
  }
});

test('a disabled contactForm keeps its fields and its intro', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(dir, 'gala/theme-pages/contact.md', CONTACT_INTRO_TEXT);
    const buildInput = await buildWithPublication(dir, {
      contactForm: { enabled: false, fields: { website: false, phone: true } },
    });
    assert.equal(buildInput.publication.contactForm.enabled, false);
    assert.deepEqual(buildInput.publication.contactForm.fields, {
      website: false,
      phone: true,
    });
    assert.equal(
      buildInput.publication.contactForm.intro.sourcePath,
      'gala/theme-pages/contact.md',
    );
  } finally {
    await cleanup();
  }
});

test('gala/theme-pages/contact.md is rendered into contactForm.intro and joins the source closure', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(dir, 'gala/theme-pages/contact.md', CONTACT_INTRO_TEXT);
    const buildInput = await buildWithPublication(dir, {
      contactForm: CONTACT_FORM,
    });
    const intro = buildInput.publication.contactForm.intro;
    assert.deepEqual(Object.keys(intro).sort(), [
      'body',
      'bodyDigest',
      'bodyMediaType',
      'renderPolicy',
      'sourceDigest',
      'sourcePath',
    ]);
    assert.equal(intro.sourcePath, 'gala/theme-pages/contact.md');
    assert.equal(
      intro.sourceDigest,
      digestOf(Buffer.from(CONTACT_INTRO_TEXT, 'utf8')),
    );
    assert.equal(intro.bodyMediaType, 'text/html');
    assert.ok(intro.body.includes('<strong>the author</strong>'), intro.body);
    assert.match(intro.bodyDigest, /^sha256:[0-9a-f]{64}$/u);
    assert.deepEqual(intro.renderPolicy, await currentRenderPolicyIdentity());
    // Not a content record, and not a policy page.
    assert.equal(
      recordOf(buildInput, 'gala/theme-pages/contact.md'),
      undefined,
    );
    assert.equal('policies' in buildInput, false);
    // The builder ends by validating the whole input, whose semantic checks put
    // the intro's file in the source closure; the file is also part of the
    // repository root digest, so removing it changes that digest.
    await rm(path.join(dir, 'gala/theme-pages/contact.md'));
    const withoutFile = await buildWithPublication(dir, {
      contactForm: CONTACT_FORM,
    });
    assert.notEqual(
      buildInput.repository.rootDigest,
      withoutFile.repository.rootDigest,
    );
  } finally {
    await cleanup();
  }
});

test('contact.md with no contactForm in publication.json is left unread', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(dir, 'gala/theme-pages/contact.md', CONTACT_INTRO_TEXT);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.equal('contactForm' in buildInput.publication, false);
    // Even an unusable file is not read when there is no form to attach it to.
    await addFile(dir, 'gala/theme-pages/contact.md', 'x'.repeat(131073));
    const unread = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.equal('contactForm' in unread.publication, false);
  } finally {
    await cleanup();
  }
});

test('an empty or whitespace-only contact.md leaves the default intro', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    for (const text of ['', '\n', ' \t \r\n\n  ']) {
      await addFile(dir, 'gala/theme-pages/contact.md', text);
      const buildInput = await buildWithPublication(dir, {
        contactForm: CONTACT_FORM,
      });
      assert.equal('intro' in buildInput.publication.contactForm, false);
    }
  } finally {
    await cleanup();
  }
});

test('contact.md over 131072 bytes is CONTACT_INTRO_TOO_LARGE; exactly 131072 bytes is accepted', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setPublication(dir, { contactForm: CONTACT_FORM });
    const over = 'x'.repeat(131073);
    await addFile(dir, 'gala/theme-pages/contact.md', over);
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.code, 'CONTACT_INTRO_TOO_LARGE');
    assert.equal(findings[0]?.severity, 'SOURCE_ERROR');
    assert.equal(findings[0]?.location, 'gala/theme-pages/contact.md');
    assert.deepEqual(findings[0]?.evidence, {
      path: 'gala/theme-pages/contact.md',
      bytes: 131073,
      maxBytes: 131072,
    });
    const atLimit = `${'x'.repeat(131071)}\n`;
    await addFile(dir, 'gala/theme-pages/contact.md', atLimit);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.equal(
      buildInput.publication.contactForm.intro.sourceDigest,
      digestOf(Buffer.from(atLimit, 'utf8')),
    );
  } finally {
    await cleanup();
  }
});

test('contact.md with an image is CONTACT_INTRO_IMAGE_UNSUPPORTED', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setPublication(dir, { contactForm: CONTACT_FORM });
    await addFile(
      dir,
      'gala/theme-pages/contact.md',
      'Write to us.\n\n![Our logo](assets/logo.png)\n',
    );
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.code, 'CONTACT_INTRO_IMAGE_UNSUPPORTED');
    assert.equal(findings[0]?.location, 'gala/theme-pages/contact.md');
    assert.deepEqual(findings[0]?.evidence, {
      path: 'gala/theme-pages/contact.md',
      images: 1,
    });
  } finally {
    await cleanup();
  }
});

test('contact.md that is a symbolic link, or one that dangles, is CONTACT_INTRO_MISSING', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await setPublication(dir, { contactForm: CONTACT_FORM });
    await addFile(dir, 'gala/theme-pages/real-contact.md', CONTACT_INTRO_TEXT);
    await symlink(
      'real-contact.md',
      path.join(dir, 'gala/theme-pages/contact.md'),
    );
    const linked = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(linked.length, 1);
    assert.equal(linked[0]?.code, 'CONTACT_INTRO_MISSING');
    assert.match(linked[0]?.detail ?? '', /is not a regular file/u);
    await rm(path.join(dir, 'gala/theme-pages/contact.md'));
    await symlink('absent.md', path.join(dir, 'gala/theme-pages/contact.md'));
    const dangling = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(dangling[0]?.code, 'CONTACT_INTRO_MISSING');
    assert.match(
      dangling[0]?.detail ?? '',
      /does not exist in the repository/u,
    );
  } finally {
    await cleanup();
  }
});

test('contact.md that links outside the repository is CONTACT_INTRO_UNSUPPORTED_TYPE', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  const outside = await mkdtemp(path.join(tmpdir(), 'gala-contact-outside-'));
  try {
    await setPublication(dir, { contactForm: CONTACT_FORM });
    await writeFile(path.join(outside, 'contact.md'), CONTACT_INTRO_TEXT);
    await mkdir(path.join(dir, 'gala/theme-pages'), { recursive: true });
    await symlink(
      path.join(outside, 'contact.md'),
      path.join(dir, 'gala/theme-pages/contact.md'),
    );
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.code, 'CONTACT_INTRO_UNSUPPORTED_TYPE');
    assert.match(findings[0]?.detail ?? '', /is outside the repository/u);
  } finally {
    await rm(outside, { recursive: true, force: true });
    await cleanup();
  }
});

const INVALID_CONTACT_FORMS = [
  ['a missing fields member', { enabled: true }],
  ['a missing enabled member', { fields: { website: true, phone: true } }],
  ['an enabled that is not a boolean', { ...CONTACT_FORM, enabled: 'yes' }],
  ['a missing phone field', { enabled: true, fields: { website: true } }],
  [
    'a field that is not a boolean',
    { enabled: true, fields: { website: 1, phone: false } },
  ],
  [
    'an unknown field',
    { enabled: true, fields: { website: true, phone: true, fax: true } },
  ],
  [
    'an intro member (it lives in contact.md)',
    { ...CONTACT_FORM, intro: 'Hello' },
  ],
  ['an unknown member', { ...CONTACT_FORM, recipient: 'a@example.invalid' }],
];

for (const [rule, contactForm] of INVALID_CONTACT_FORMS) {
  test(`publication.contactForm with ${rule} is a schema refusal naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await addFile(dir, 'gala/theme-pages/contact.md', CONTACT_INTRO_TEXT);
      await assertPublicationRefused(dir, { contactForm });
    } finally {
      await cleanup();
    }
  });
}

test('a publication.json member the toolchain does not know is refused, never copied', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await assertPublicationRefused(dir, { audience: { sharing: true } });
  } finally {
    await cleanup();
  }
});

test('interactions-config follows reaches modules.interactions.config, enabled or disabled', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    for (const follows of [{ enabled: true }, { enabled: false }]) {
      await writeInteractionsConfig(dir, {
        ...VALID_INTERACTIONS_CONFIG,
        follows,
      });
      const buildInput = /** @type {any} */ (
        await buildBuildInputFromRepository({
          repositoryDirectory: dir,
          env: {},
        })
      );
      assert.deepEqual(buildInput.modules.interactions.config.follows, follows);
    }
  } finally {
    await cleanup();
  }
});

test('an interactions.json without follows leaves the member absent', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await writeInteractionsConfig(dir, VALID_INTERACTIONS_CONFIG);
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.equal('follows' in buildInput.modules.interactions.config, false);
  } finally {
    await cleanup();
  }
});

const INVALID_FOLLOWS = [
  ['an enabled that is not a boolean', { enabled: 'true' }],
  ['a missing enabled member', {}],
  ['an unknown member', { enabled: true, notify: true }],
  ['a value that is not an object', true],
];

for (const [rule, follows] of INVALID_FOLLOWS) {
  test(`interactions-config follows with ${rule} is a schema refusal naming interactions.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await writeInteractionsConfig(dir, {
        ...VALID_INTERACTIONS_CONFIG,
        follows,
      });
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError, String(error));
          assert.equal(error.location, 'gala/modules/interactions.json');
          assert.equal(
            error.schemaId,
            'urn:gala:schema:interactions-config:2.0.0',
          );
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

test('every audience member together builds a schema-valid input', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(dir, 'gala/theme-pages/contact.md', CONTACT_INTRO_TEXT);
    await writeInteractionsConfig(dir, {
      ...VALID_INTERACTIONS_CONFIG,
      follows: { enabled: true },
    });
    const buildInput = await buildWithPublication(dir, {
      sharing: { targets: ['bluesky', 'copy-link'] },
      newsletter: GALASCRIBE_NEWSLETTER,
      contactForm: CONTACT_FORM,
    });
    assert.deepEqual(buildInput.publication.sharing.targets, [
      'bluesky',
      'copy-link',
    ]);
    assert.equal(buildInput.publication.newsletter.mode, 'galascribe');
    assert.equal(buildInput.publication.contactForm.enabled, true);
    assert.equal(buildInput.modules.interactions.config.follows.enabled, true);
  } finally {
    await cleanup();
  }
});

// --- Listen (schemas 3.26.0) -------------------------------------------------

let listenPostCount = 0;

/**
 * Add an article whose front matter offers audio.
 *
 * @param {string} dir the mutable repository copy
 * @param {string} slug the post's slug and file name
 * @param {unknown} listen the front matter `listen` member
 * @param {Record<string, unknown>} [fields] more front matter overrides
 * @returns {Promise<void>} resolves once written
 */
async function addListenPost(dir, slug, listen, fields = {}) {
  listenPostCount += 1;
  await addDocument(
    dir,
    `${slug}.md`,
    {
      id: `01912345-6789-7abc-89ab-01234567${listenPostCount.toString(16).padStart(4, '0')}`,
      title: `Post ${slug}`,
      slug,
      listen,
      ...fields,
    },
    'Body\n',
  );
}

const VALID_LISTEN = Object.freeze({
  audio: 'assets/listen/episode.mp3',
  durationSeconds: 424,
  format: 'conversation',
});

test('a repository without a listen setting builds publication.listen as disabled, and no post has listen', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: {},
    })
  );
  assert.deepEqual(buildInput.publication.listen, { enabled: false });
  assert.equal(buildInput.content.length, 2);
  for (const record of buildInput.content) {
    assert.equal('listen' in record.frontmatter, false, record.sourcePath);
  }
});

test('publication.listen reaches the build input as {enabled}, and a disabled one stays present', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const on = await buildWithPublication(dir, { listen: { enabled: true } });
    assert.deepEqual(on.publication.listen, { enabled: true });
    const off = await buildWithPublication(dir, { listen: { enabled: false } });
    assert.deepEqual(off.publication.listen, { enabled: false });
    // The setting is the publication's alone: it adds nothing to a post.
    for (const record of on.content) {
      assert.equal('listen' in record.frontmatter, false, record.sourcePath);
    }
  } finally {
    await cleanup();
  }
});

test("an article's listen reaches its front matter in the build input, with the audio file described by its bytes", async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    /** @type {[string, string, Buffer, string, number, string][]} */
    const episodes = [
      [
        'tagged',
        'assets/listen/tagged.mp3',
        audioBytes('mp3-id3', 'tagged'),
        'audio/mpeg',
        424,
        'conversation',
      ],
      [
        'untagged',
        'assets/listen/untagged.mp3',
        audioBytes('mp3-sync', 'untagged'),
        'audio/mpeg',
        1,
        'narration',
      ],
      [
        'talk',
        'assets/listen/talk.m4a',
        audioBytes('m4a', 'talk'),
        'audio/mp4',
        10800,
        'debate',
      ],
      [
        'sketch',
        'assets/listen/sketch.m4a',
        audioBytes('m4a', 'sketch'),
        'audio/mp4',
        95,
        'skit',
      ],
    ];
    for (const [slug, audio, bytes, , durationSeconds, format] of episodes) {
      await addFile(dir, audio, bytes);
      await addListenPost(dir, slug, { audio, durationSeconds, format });
    }
    const { buildInput } = await buildWithWarnings(dir);
    for (const [
      slug,
      audio,
      bytes,
      mediaType,
      durationSeconds,
      format,
    ] of episodes) {
      const record = recordOf(buildInput, `content/${slug}.md`);
      assert.deepEqual(
        record.frontmatter.listen,
        {
          audio: {
            sourcePath: audio,
            mediaType,
            bytes: bytes.byteLength,
            sha256: digestOf(bytes),
          },
          durationSeconds,
          format,
        },
        slug,
      );
      // The audio is not a body image: the document has no media[].
      assert.equal('media' in record, false, slug);
    }
    assert.equal(
      'listen' in recordOf(buildInput, 'content/hello-world.md').frontmatter,
      false,
    );
    assert.equal(
      'listen' in recordOf(buildInput, 'gala/theme-pages/about.md').frontmatter,
      false,
    );
  } finally {
    await cleanup();
  }
});

test('two posts that name the same audio file both carry it, described once', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const bytes = audioBytes('mp3-id3', 'shared');
    await addFile(dir, VALID_LISTEN.audio, bytes);
    await addListenPost(dir, 'first', VALID_LISTEN);
    await addListenPost(dir, 'second', { ...VALID_LISTEN, format: 'skit' });
    const { buildInput } = await buildWithWarnings(dir);
    const first = recordOf(buildInput, 'content/first.md').frontmatter.listen;
    const second = recordOf(buildInput, 'content/second.md').frontmatter.listen;
    assert.deepEqual(first.audio, {
      sourcePath: VALID_LISTEN.audio,
      mediaType: 'audio/mpeg',
      bytes: bytes.byteLength,
      sha256: digestOf(bytes),
    });
    assert.deepEqual(second.audio, first.audio);
    assert.equal(second.format, 'skit');
  } finally {
    await cleanup();
  }
});

test('an audio file that cannot be used fails the build with MEDIA_REFERENCE_UNRESOLVED, the post and /listen/audio', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const m4a = audioBytes('m4a', 'x');
    const mp3 = audioBytes('mp3-id3', 'y');
    await addFile(dir, 'assets/listen/m4a-named-mp3.mp3', m4a);
    await addFile(dir, 'assets/listen/mp3-named-m4a.m4a', mp3);
    await addFile(dir, 'assets/listen/notes.mp3', 'not audio');
    await addFile(dir, 'stray/outside.mp3', mp3);
    /** @type {[string, string, RegExp][]} */
    const cases = [
      [
        'assets/listen/m4a-named-mp3.mp3',
        'EXTENSION_MISMATCH',
        /ends in "\.mp3" but holds M4A audio/u,
      ],
      [
        'assets/listen/mp3-named-m4a.m4a',
        'EXTENSION_MISMATCH',
        /ends in "\.m4a" but holds MP3 audio/u,
      ],
      [
        'stray/outside.mp3',
        'OUTSIDE_ASSET_ROOTS',
        /is not under an asset root declared in gala\/repository\.json \("assets\/"\)/u,
      ],
      [
        'assets/listen/missing.mp3',
        'FILE_MISSING',
        /does not exist in the repository/u,
      ],
      [
        'assets/listen/notes.mp3',
        'UNSUPPORTED_FORMAT',
        /is not an MP3 or M4A audio file/u,
      ],
    ];
    for (const [audio, reason, detail] of cases) {
      await addListenPost(dir, 'broken', { ...VALID_LISTEN, audio });
      const findings = await intakeFindings(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
      );
      assert.equal(findings.length, 1, audio);
      const [finding] = findings;
      assert.equal(finding?.code, 'MEDIA_REFERENCE_UNRESOLVED', audio);
      assert.equal(finding?.severity, 'SOURCE_ERROR');
      assert.equal(finding?.location, 'content/broken.md');
      assert.deepEqual(finding?.evidence, {
        document: 'content/broken.md',
        path: audio,
        origin: 'listen',
        pointer: '/listen/audio',
        reason,
      });
      assert.match(
        finding?.detail ?? '',
        new RegExp(
          `^content/broken\\.md: the listen audio "${audio.replace(/[.]/gu, '\\.')}" `,
          'u',
        ),
      );
      assert.match(finding?.detail ?? '', detail);
    }
  } finally {
    await cleanup();
  }
});

test('with no declared asset root the audio is refused, saying so', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(dir, VALID_LISTEN.audio, audioBytes('mp3-id3'));
    await addListenPost(dir, 'episode', VALID_LISTEN);
    const [finding] = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(finding?.code, 'MEDIA_REFERENCE_UNRESOLVED');
    assert.equal(
      /** @type {Record<string, unknown>} */ (finding?.evidence ?? {}).reason,
      'OUTSIDE_ASSET_ROOTS',
    );
    assert.match(finding?.detail ?? '', /none are declared/u);
  } finally {
    await cleanup();
  }
});

test('an audio file over 25 MiB fails the build with MEDIA_LIMIT_EXCEEDED naming the post, the path and /listen/audio', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    // A sparse file: only the first bytes are real, and a file over the limit
    // is never read.
    await addFile(dir, 'assets/listen/huge.mp3', audioBytes('mp3-id3', ''));
    await truncate(
      path.join(dir, 'assets/listen/huge.mp3'),
      25 * 1024 * 1024 + 1,
    );
    await addListenPost(dir, 'huge', {
      ...VALID_LISTEN,
      audio: 'assets/listen/huge.mp3',
    });
    const [finding] = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
    );
    assert.equal(finding?.code, 'MEDIA_LIMIT_EXCEEDED');
    assert.deepEqual(finding?.evidence, {
      limit: 'AUDIO_BYTES',
      document: 'content/huge.md',
      path: 'assets/listen/huge.mp3',
      bytes: 25 * 1024 * 1024 + 1,
      max: 25 * 1024 * 1024,
      pointer: '/listen/audio',
    });
    assert.equal(finding?.location, 'content/huge.md');
    assert.match(finding?.detail ?? '', /at most 26214400 bytes \(25 MiB\)/u);
  } finally {
    await cleanup();
  }
});

test('image problems and audio problems are reported together in one failure', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addDocument(
      dir,
      'both.md',
      {
        slug: 'both',
        id: '01912345-6789-7abc-89ab-0123456789b1',
        listen: { ...VALID_LISTEN, audio: 'assets/listen/gone.mp3' },
      },
      '![gone](assets/gone.png)\n',
    );
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      (/** @type {RepositoryIntakeError} */ error) => {
        assert.ok(error instanceof RepositoryIntakeError, String(error));
        assert.match(
          error.message,
          /^2 problem\(s\) with images and audio referenced from content$/u,
        );
        assert.deepEqual(
          error.findings.map(
            (finding) =>
              /** @type {Record<string, unknown>} */ (finding.evidence).origin,
          ),
          ['body', 'listen'],
        );
        return true;
      },
    );
    // Audio alone is named alone.
    await addDocument(
      dir,
      'both.md',
      {
        slug: 'both',
        id: '01912345-6789-7abc-89ab-0123456789b1',
        listen: { ...VALID_LISTEN, audio: 'assets/listen/gone.mp3' },
      },
      'Body\n',
    );
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      /^RepositoryIntakeError: 1 problem\(s\) with audio referenced from content$/u,
    );
  } finally {
    await cleanup();
  }
});

test("a draft's audio is only looked at when drafts are part of the build", async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addListenPost(
      dir,
      'later',
      { ...VALID_LISTEN, audio: 'assets/listen/later.mp3' },
      { status: 'draft', publishedAt: undefined },
    );
    // Publish mode leaves the draft out, so its missing audio is no problem.
    const published = await buildWithWarnings(dir);
    assert.equal(recordOf(published.buildInput, 'content/later.md'), undefined);
    // A candidate render includes it as unlisted, and checks the audio.
    await rejectsWithFindingCode(
      buildBuildInputFromRepository({
        repositoryDirectory: dir,
        includeDraftsAsUnlisted: true,
      }),
      'MEDIA_REFERENCE_UNRESOLVED',
    );
    const bytes = audioBytes('mp3-sync', 'later');
    await addFile(dir, 'assets/listen/later.mp3', bytes);
    const candidate = await buildWithWarnings(dir, true);
    const record = recordOf(candidate.buildInput, 'content/later.md');
    assert.equal(record.frontmatter.status, 'unlisted');
    assert.equal(record.frontmatter.listen.audio.sha256, digestOf(bytes));
  } finally {
    await cleanup();
  }
});

const INVALID_PUBLICATION_LISTEN = [
  ['an enabled that is not a boolean', { enabled: 'true' }],
  ['a missing enabled member', {}],
  ['an unknown member', { enabled: true, voices: 2 }],
  ['a value that is not an object', true],
];

for (const [rule, listen] of INVALID_PUBLICATION_LISTEN) {
  test(`publication.listen with ${rule} is a schema refusal naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await assertPublicationRefused(dir, { listen });
    } finally {
      await cleanup();
    }
  });
}

/**
 * @param {string} omitted the member to leave out
 * @returns {Record<string, unknown>} a valid `listen` without it
 */
function listenWithout(omitted) {
  return Object.fromEntries(
    Object.entries(VALID_LISTEN).filter(([member]) => member !== omitted),
  );
}

/** @type {[string, unknown, Record<string, unknown>][]} */
const INVALID_FRONTMATTER_LISTEN = [
  ['a missing audio', listenWithout('audio'), {}],
  ['a missing durationSeconds', listenWithout('durationSeconds'), {}],
  ['a missing format', listenWithout('format'), {}],
  ['a duration of 0', { ...VALID_LISTEN, durationSeconds: 0 }, {}],
  [
    'a duration over three hours',
    { ...VALID_LISTEN, durationSeconds: 10801 },
    {},
  ],
  ['a fractional duration', { ...VALID_LISTEN, durationSeconds: 1.5 }, {}],
  ['a format that is not offered', { ...VALID_LISTEN, format: 'podcast' }, {}],
  [
    'audio that is not an .mp3 or .m4a path',
    { ...VALID_LISTEN, audio: 'assets/listen/episode.wav' },
    {},
  ],
  ['an unknown member', { ...VALID_LISTEN, voices: 2 }, {}],
  ['a value that is not an object', VALID_LISTEN.audio, {}],
  ['a post that is not an article', VALID_LISTEN, { kind: 'page' }],
];

for (const [rule, listen, fields] of INVALID_FRONTMATTER_LISTEN) {
  test(`front matter listen with ${rule} is a schema refusal naming the post`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await declareAssetRoots(dir, ['assets']);
      await addFile(dir, VALID_LISTEN.audio, audioBytes('mp3-id3'));
      await addListenPost(dir, 'broken', listen, fields);
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        (/** @type {SchemaValidationError} */ error) => {
          assert.ok(error instanceof SchemaValidationError, String(error));
          assert.equal(error.location, 'content/broken.md');
          assert.equal(
            error.schemaId,
            'urn:gala:schema:content-frontmatter:2.0.0',
          );
          assert.ok(error.diagnostics.length > 0);
          return true;
        },
      );
    } finally {
      await cleanup();
    }
  });
}

test('the listen setting and a post with audio together build a schema-valid input', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const bytes = audioBytes('m4a', 'whole');
    await addFile(dir, 'assets/listen/whole.m4a', bytes);
    await addListenPost(dir, 'whole', {
      ...VALID_LISTEN,
      audio: 'assets/listen/whole.m4a',
    });
    const buildInput = await buildWithPublication(dir, {
      listen: { enabled: true },
    });
    assert.deepEqual(buildInput.publication.listen, { enabled: true });
    assert.equal(
      recordOf(buildInput, 'content/whole.md').frontmatter.listen.audio
        .mediaType,
      'audio/mp4',
    );
  } finally {
    await cleanup();
  }
});

const RECOMMENDATIONS = Object.freeze([
  Object.freeze({
    url: 'https://friend.example.invalid/',
    title: 'A friend',
    description: 'Writes about gardens.',
    addedOn: '2026-10-01',
  }),
  Object.freeze({ url: 'https://other.example.invalid/', title: 'Another' }),
]);

test('a repository without recommendations builds a publication without the member', async () => {
  const buildInput = /** @type {any} */ (
    await buildBuildInputFromRepository({
      repositoryDirectory: FIXTURE_REPOSITORY,
      env: {},
    })
  );
  assert.equal('recommendations' in buildInput.publication, false);
});

test('publication.recommendations reaches the build input as authored, member by member', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const buildInput = await buildWithPublication(dir, {
      recommendations: RECOMMENDATIONS,
    });
    assert.deepEqual(buildInput.publication.recommendations, RECOMMENDATIONS);
    // A copy, not the parsed document's own array.
    assert.notEqual(buildInput.publication.recommendations, RECOMMENDATIONS);

    const empty = await buildWithPublication(dir, { recommendations: [] });
    assert.deepEqual(empty.publication.recommendations, []);
  } finally {
    await cleanup();
  }
});

const INVALID_RECOMMENDATIONS = [
  [
    'more than 24 items',
    Array.from({ length: 25 }, (_, index) => ({
      url: `https://site-${index}.example.invalid/`,
      title: `Site ${index}`,
    })),
  ],
  ['an http address', [{ url: 'http://friend.example.invalid/', title: 'A' }]],
  ['no title', [{ url: 'https://friend.example.invalid/' }]],
  [
    'an unknown member',
    [{ url: 'https://friend.example.invalid/', title: 'A', extra: true }],
  ],
  [
    'a malformed addedOn',
    [{ url: 'https://friend.example.invalid/', title: 'A', addedOn: 'May' }],
  ],
];

for (const [rule, recommendations] of INVALID_RECOMMENDATIONS) {
  test(`publication.recommendations with ${rule} is a schema refusal naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await assertPublicationRefused(dir, { recommendations });
    } finally {
      await cleanup();
    }
  });
}

test('a Galascribe newsletter carries its welcome email and afterSignupUrl into the build input', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const newsletter = {
      ...GALASCRIBE_NEWSLETTER,
      welcome: {
        subject: 'Welcome aboard',
        body: 'Thanks for subscribing.\nNew posts arrive by email.',
      },
      afterSignupUrl: 'https://thanks.example.invalid/subscribed',
    };
    const buildInput = await buildWithPublication(dir, { newsletter });
    assert.deepEqual(buildInput.publication.newsletter, newsletter);

    const welcomeOnly = {
      ...GALASCRIBE_NEWSLETTER,
      welcome: { subject: 'Hello', body: 'Hi.' },
    };
    const only = await buildWithPublication(dir, { newsletter: welcomeOnly });
    assert.deepEqual(only.publication.newsletter, welcomeOnly);
    assert.equal('afterSignupUrl' in only.publication.newsletter, false);
  } finally {
    await cleanup();
  }
});

for (const [rule, newsletter] of [
  [
    'a multi-line welcome subject',
    {
      ...GALASCRIBE_NEWSLETTER,
      welcome: { subject: 'Line one\nLine two', body: 'Hi.' },
    },
  ],
  [
    'a welcome without a body',
    { ...GALASCRIBE_NEWSLETTER, welcome: { subject: 'Hello' } },
  ],
  [
    'an http afterSignupUrl',
    {
      ...GALASCRIBE_NEWSLETTER,
      afterSignupUrl: 'http://thanks.example.invalid/',
    },
  ],
  [
    'a welcome on a link-mode newsletter',
    { ...LINK_NEWSLETTER, welcome: { subject: 'Hello', body: 'Hi.' } },
  ],
]) {
  test(`publication.newsletter with ${rule} is a schema refusal naming publication.json`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      await assertPublicationRefused(dir, { newsletter });
    } finally {
      await cleanup();
    }
  });
}

test('interactions comments.likes reaches the build input inside the embedded config', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    for (const likes of [true, false]) {
      const config = {
        ...VALID_INTERACTIONS_CONFIG,
        comments: { ...VALID_INTERACTIONS_CONFIG.comments, likes },
      };
      await writeInteractionsConfig(dir, config);
      const buildInput = /** @type {any} */ (
        await buildBuildInputFromRepository({
          repositoryDirectory: dir,
          env: {},
        })
      );
      assert.deepEqual(buildInput.modules.interactions.config, config);
      assert.equal(
        buildInput.modules.interactions.config.comments.likes,
        likes,
      );
    }
    // A configuration without the member still validates and stays without it.
    await writeInteractionsConfig(dir, VALID_INTERACTIONS_CONFIG);
    const plain = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.equal('likes' in plain.modules.interactions.config.comments, false);

    await writeInteractionsConfig(dir, {
      ...VALID_INTERACTIONS_CONFIG,
      comments: { ...VALID_INTERACTIONS_CONFIG.comments, likes: 'yes' },
    });
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
      (/** @type {SchemaValidationError} */ error) => {
        assert.ok(error instanceof SchemaValidationError, String(error));
        return true;
      },
    );
  } finally {
    await cleanup();
  }
});

/**
 * The Markdown of a `file` block.
 *
 * @param {string} filePath the block's `path`
 * @param {string} [title] the block's `title`
 * @returns {string} the fenced block
 */
function fileBlock(filePath, title = 'A download') {
  return `\`\`\`file\npath: ${filePath}\ntitle: ${title}\n\`\`\`\n`;
}

test('a file block becomes a PDF entry of the document media[], beside body images, ordered by path', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const report = pdfBytes('report');
    const guide = pdfBytes('guide');
    const photo = imageBytes('png', 'photo');
    await addFile(dir, 'assets/files/report.pdf', report);
    await addFile(dir, 'assets/files/guide.pdf', guide);
    await addFile(dir, 'assets/photo.png', photo);
    await addDocument(
      dir,
      'downloads.md',
      { slug: 'downloads', id: '01912345-6789-7abc-89ab-0123456789d1' },
      `![photo](assets/photo.png)\n\n${fileBlock('assets/files/report.pdf')}\n${fileBlock('./assets/files/guide.pdf', 'Guide')}\n${fileBlock('assets/files/report.pdf', 'Again')}`,
    );
    await addDocument(
      dir,
      'plain.md',
      { slug: 'plain', id: '01912345-6789-7abc-89ab-0123456789d2' },
      'No blocks.\n',
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    const record = recordOf(buildInput, 'content/downloads.md');
    assert.deepEqual(record.media, [
      {
        path: 'assets/files/guide.pdf',
        sourceDigest: `sha256:${createHash('sha256').update(guide).digest('hex')}`,
        mediaType: 'application/pdf',
        byteLength: guide.byteLength,
      },
      {
        path: 'assets/files/report.pdf',
        sourceDigest: `sha256:${createHash('sha256').update(report).digest('hex')}`,
        mediaType: 'application/pdf',
        byteLength: report.byteLength,
      },
      {
        path: 'assets/photo.png',
        sourceDigest: `sha256:${createHash('sha256').update(photo).digest('hex')}`,
        mediaType: 'image/png',
        byteLength: photo.byteLength,
      },
    ]);
    assert.match(
      record.body,
      /<figure class="g-file" data-gala-block="file"><a href="assets\/files\/report\.pdf">/u,
    );
    assert.equal('media' in recordOf(buildInput, 'content/plain.md'), false);
  } finally {
    await cleanup();
  }
});

test('a malformed file block is code, so it names no file and needs none', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addDocument(
      dir,
      'code.md',
      { slug: 'code', id: '01912345-6789-7abc-89ab-0123456789d3' },
      '```file\npath: assets/files/missing.pdf\n```\n',
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    assert.equal('media' in recordOf(buildInput, 'content/code.md'), false);
  } finally {
    await cleanup();
  }
});

test('a file block whose PDF is missing fails the build with MEDIA_REFERENCE_UNRESOLVED, the document and origin file', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addDocument(
      dir,
      'broken.md',
      { slug: 'broken', id: '01912345-6789-7abc-89ab-0123456789d4' },
      fileBlock('assets/files/missing.pdf'),
    );
    const [finding, ...rest] = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(rest.length, 0);
    assert.equal(finding?.code, 'MEDIA_REFERENCE_UNRESOLVED');
    assert.equal(finding?.location, 'content/broken.md');
    assert.deepEqual(finding?.evidence, {
      document: 'content/broken.md',
      path: 'assets/files/missing.pdf',
      origin: 'file',
      reason: 'FILE_MISSING',
    });
    assert.equal(
      finding?.detail,
      'content/broken.md: the file "assets/files/missing.pdf" does not exist in the repository.',
    );
  } finally {
    await cleanup();
  }
});

test('a file block whose file is not a PDF, or is outside every asset root, is refused', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/files/fake.pdf', 'plain text');
    await addFile(dir, 'docs/real.pdf', pdfBytes('real'));
    await addDocument(
      dir,
      'refused.md',
      { slug: 'refused', id: '01912345-6789-7abc-89ab-0123456789d5' },
      `${fileBlock('assets/files/fake.pdf')}\n${fileBlock('docs/real.pdf')}`,
    );
    const findings = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.deepEqual(
      findings.map((finding) => [
        finding.code,
        /** @type {any} */ (finding.evidence).reason,
        /** @type {any} */ (finding.evidence).path,
      ]),
      [
        [
          'MEDIA_REFERENCE_UNRESOLVED',
          'UNSUPPORTED_FORMAT',
          'assets/files/fake.pdf',
        ],
        ['MEDIA_REFERENCE_UNRESOLVED', 'OUTSIDE_ASSET_ROOTS', 'docs/real.pdf'],
      ],
    );
  } finally {
    await cleanup();
  }
});

test('a PDF over 10 MiB fails the build with MEDIA_LIMIT_EXCEEDED naming the document and the path', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    // A sparse file: only the first bytes are real, and a file over the limit
    // is never read.
    await addFile(dir, 'assets/files/huge.pdf', pdfBytes('huge'));
    await truncate(
      path.join(dir, 'assets/files/huge.pdf'),
      10 * 1024 * 1024 + 1,
    );
    await addDocument(
      dir,
      'huge.md',
      { slug: 'huge', id: '01912345-6789-7abc-89ab-0123456789d6' },
      fileBlock('assets/files/huge.pdf'),
    );
    const [finding] = await intakeFindings(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
    );
    assert.equal(finding?.code, 'MEDIA_LIMIT_EXCEEDED');
    assert.deepEqual(finding?.evidence, {
      limit: 'FILE_BYTES',
      document: 'content/huge.md',
      path: 'assets/files/huge.pdf',
      bytes: 10 * 1024 * 1024 + 1,
      max: 10 * 1024 * 1024,
    });
    assert.equal(finding?.location, 'content/huge.md');
    assert.match(finding?.detail ?? '', /at most 10485760 bytes \(10 MiB\)/u);
  } finally {
    await cleanup();
  }
});

test('file problems, image problems and audio problems are reported together in one failure', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    await addDocument(
      dir,
      'all.md',
      {
        slug: 'all',
        id: '01912345-6789-7abc-89ab-0123456789d7',
        listen: { ...VALID_LISTEN, audio: 'assets/listen/gone.mp3' },
      },
      `![gone](assets/gone.png)\n\n${fileBlock('assets/files/gone.pdf')}`,
    );
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} }),
      (/** @type {RepositoryIntakeError} */ error) => {
        assert.ok(error instanceof RepositoryIntakeError, String(error));
        assert.equal(
          error.message,
          '3 problem(s) with images and audio and files referenced from content',
        );
        assert.deepEqual(
          error.findings.map(
            (finding) => /** @type {any} */ (finding.evidence).origin,
          ),
          ['body', 'listen', 'file'],
        );
        return true;
      },
    );
  } finally {
    await cleanup();
  }
});

// --- Podcast feed (schemas 3.53.0) ---------------------------------------

const PODCAST = Object.freeze({
  enabled: true,
  category: 'Technology',
  explicit: false,
  cover: 'assets/podcast-cover.png',
  description: 'Spoken versions of the posts.',
  ownerEmail: 'host@example.invalid',
});

/**
 * @param {string} dir the mutable repository copy
 * @param {Record<string, unknown>} listen publication.json `listen`
 * @param {Buffer | null} cover the cover file written at the podcast path
 * @returns {Promise<{buildInput: any, warnings: import('../src/types.js').PublishActionFinding[]}>} the build input and the non-blocking findings
 */
async function buildWithPodcast(dir, listen, cover) {
  await declareAssetRoots(dir, ['assets']);
  if (cover !== null) {
    await addFile(dir, 'assets/podcast-cover.png', cover);
  }
  await setPublication(dir, { listen });
  const result = await buildWithWarnings(dir);
  return {
    buildInput: /** @type {any} */ (result.buildInput),
    warnings: result.warnings,
  };
}

test('a podcast with a valid cover reaches the build input with the cover as a resolved file', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const cover = sizedImageBytes('png', 1400, 1400);
    const { buildInput, warnings } = await buildWithPodcast(
      dir,
      { enabled: true, podcast: PODCAST },
      cover,
    );
    assert.deepEqual(buildInput.publication.listen, {
      enabled: true,
      podcast: {
        enabled: true,
        category: 'Technology',
        explicit: false,
        cover: {
          path: 'assets/podcast-cover.png',
          sourceDigest: digestOf(cover),
        },
        description: 'Spoken versions of the posts.',
        ownerEmail: 'host@example.invalid',
      },
    });
    assert.deepEqual(warnings, []);
    // The cover file is part of the repository digest (the source closure):
    // changing its bytes changes the root digest.
    await addFile(
      dir,
      'assets/podcast-cover.png',
      sizedImageBytes('png', 1400, 1400, 'other'),
    );
    const again = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    assert.notEqual(
      again.repository.rootDigest,
      buildInput.repository.rootDigest,
    );
  } finally {
    await cleanup();
  }
});

test('a JPEG cover of 3000 pixels is accepted', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addFile(
      dir,
      'assets/podcast-cover.jpg',
      sizedImageBytes('jpeg', 3000, 3000),
    );
    const { buildInput, warnings } = await buildWithPodcast(
      dir,
      {
        enabled: true,
        podcast: { ...PODCAST, cover: 'assets/podcast-cover.jpg' },
      },
      null,
    );
    assert.equal(
      buildInput.publication.listen.podcast.cover.path,
      'assets/podcast-cover.jpg',
    );
    assert.deepEqual(warnings, []);
  } finally {
    await cleanup();
  }
});

/**
 * @param {Buffer | null} cover the cover file, or null for none
 * @param {RegExp} why what the warning says is wrong
 * @returns {Promise<void>} resolves once asserted
 */
async function assertCoverDegrades(cover, why) {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const { buildInput, warnings } = await buildWithPodcast(
      dir,
      { enabled: true, podcast: PODCAST },
      cover,
    );
    assert.deepEqual(buildInput.publication.listen, { enabled: true });
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.code, 'PODCAST_COVER_UNUSABLE');
    assert.equal(warnings[0]?.severity, 'WARNING');
    assert.match(warnings[0]?.detail ?? '', why);
    assert.equal(buildInput.content.length, 2);
  } finally {
    await cleanup();
  }
}

test('a missing podcast cover leaves the podcast out and warns; the publish does not fail', async () => {
  await assertCoverDegrades(null, /does not exist/u);
});

test('a podcast cover that is not an image leaves the podcast out and warns', async () => {
  await assertCoverDegrades(Buffer.from('not an image'), /not a PNG, JPEG/u);
});

test('a podcast cover that is a GIF leaves the podcast out and warns', async () => {
  await assertCoverDegrades(imageBytes('gif'), /not a PNG or JPEG/u);
});

test('a podcast cover that is not square or out of range leaves the podcast out and warns', async () => {
  await assertCoverDegrades(sizedImageBytes('png', 1400, 1500), /square/u);
  await assertCoverDegrades(sizedImageBytes('png', 1000, 1000), /square/u);
  await assertCoverDegrades(sizedImageBytes('png', 3001, 3001), /square/u);
});

test('a disabled podcast, or Listen off, passes through without a warning for a bad cover', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const small = sizedImageBytes('png', 100, 100);
    const off = await buildWithPodcast(
      dir,
      { enabled: true, podcast: { ...PODCAST, enabled: false } },
      small,
    );
    assert.equal(off.buildInput.publication.listen.podcast.enabled, false);
    assert.equal(
      off.buildInput.publication.listen.podcast.cover.sourceDigest,
      digestOf(small),
    );
    assert.deepEqual(off.warnings, []);
    const listenOff = await buildWithPodcast(
      dir,
      { enabled: false, podcast: PODCAST },
      small,
    );
    assert.equal(listenOff.buildInput.publication.listen.enabled, false);
    assert.equal(listenOff.buildInput.publication.listen.podcast.enabled, true);
    assert.deepEqual(listenOff.warnings, []);
    // With no cover file at all the member is left out silently.
    await rm(path.join(dir, 'assets/podcast-cover.png'));
    const gone = await buildWithPodcast(
      dir,
      { enabled: false, podcast: PODCAST },
      null,
    );
    assert.deepEqual(gone.buildInput.publication.listen, { enabled: false });
    assert.deepEqual(gone.warnings, []);
  } finally {
    await cleanup();
  }
});

test('an unknown member inside podcast is a publication schema refusal', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await assertPublicationRefused(dir, {
      listen: { enabled: true, podcast: { ...PODCAST, surprise: true } },
    });
  } finally {
    await cleanup();
  }
});

test('newsletterTag and newsletterSubjectB pass validation and stay out of the build input front matter', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await addDocument(
      dir,
      'tagged.md',
      {
        id: '01912345-6789-7abc-89ab-0123456799aa',
        title: 'Tagged',
        slug: 'tagged',
        newsletterTag: 'weekly',
        newsletterSubjectB: 'A different subject',
      },
      'Body\n',
    );
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir, env: {} })
    );
    const record = recordOf(buildInput, 'content/tagged.md');
    assert.equal('newsletterTag' in record.frontmatter, false);
    assert.equal('newsletterSubjectB' in record.frontmatter, false);
    assert.equal(record.frontmatter.slug, 'tagged');
  } finally {
    await cleanup();
  }
});

// --- Podcast feed: what intake lets through, the template accepts ---------

/**
 * The renderer's check of `publication.listen.podcast` on what intake emitted.
 * Template 4.32.0 deleted its own text rules (`withoutPodcast`); the build
 * input schema (schemas 3.69.0) is the check now, so the emitted input must
 * validate against it.
 *
 * @param {Record<string, any>} buildInput the emitted build input
 * @returns {Promise<void>} resolves once checked
 */
async function assertTemplateAcceptsListen(buildInput) {
  const { validateGalaDocument } = await import('../src/schema.js');
  const result = validateGalaDocument(
    'urn:gala:schema:build-input:2.0.0',
    buildInput,
  );
  assert.equal(result.valid, true, JSON.stringify(result.diagnostics));
}

/** @type {[string, Record<string, string>][]} */
const TEXT_PROBLEMS = [
  [
    'an owner address without a dot in its domain',
    { ownerEmail: 'host@localhost' },
  ],
  ['an owner address with a quote', { ownerEmail: 'ho"st@example.invalid' }],
  [
    'an owner address of more than 254 characters',
    { ownerEmail: `${'a'.repeat(250)}@x.co` },
  ],
  ['a blank category', { category: '   ' }],
  [
    'a description with a line break',
    { description: 'first line\nsecond line' },
  ],
  ['a description of blanks', { description: '   ' }],
];
for (const [label, podcast] of TEXT_PROBLEMS) {
  test(`a podcast with ${label} (the schema allows it; intake still leaves it out, as it did when the template refused it) is left out with a warning, so the build does not fail closed`, async () => {
    const { dir, cleanup } = await mutableFixtureCopy();
    try {
      const cover = sizedImageBytes('png', 1400, 1400);
      const { buildInput, warnings } = await buildWithPodcast(
        dir,
        { enabled: true, podcast: { ...PODCAST, ...podcast } },
        cover,
      );
      assert.deepEqual(buildInput.publication.listen, { enabled: true });
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0]?.code, 'PODCAST_SETTING_UNUSABLE');
      assert.equal(warnings[0]?.severity, 'WARNING');
      const echoed = JSON.stringify(warnings[0]);
      for (const value of Object.values(podcast)) {
        assert.equal(echoed.includes(String(value)), false);
      }
      await assertTemplateAcceptsListen(buildInput);
      // Switched off, the member is left out without a warning: the template
      // checks it whether or not the feed is on.
      const off = await buildWithPodcast(
        dir,
        { enabled: true, podcast: { ...PODCAST, ...podcast, enabled: false } },
        cover,
      );
      assert.deepEqual(off.buildInput.publication.listen, { enabled: true });
      assert.deepEqual(off.warnings, []);
    } finally {
      await cleanup();
    }
  });
}

test('every podcast intake emits is accepted by the template check, in each combination of Listen, podcast and cover', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const cover = sizedImageBytes('png', 2000, 2000);
    for (const listenOn of [true, false]) {
      for (const podcastOn of [true, false]) {
        for (const file of [cover, sizedImageBytes('png', 10, 10), null]) {
          await rm(path.join(dir, 'assets/podcast-cover.png'), { force: true });
          const { buildInput } = await buildWithPodcast(
            dir,
            { enabled: listenOn, podcast: { ...PODCAST, enabled: podcastOn } },
            file,
          );
          await assertTemplateAcceptsListen(buildInput);
        }
      }
    }
  } finally {
    await cleanup();
  }
});

test('a podcast cover that is a symbolic link, a directory, outside the asset roots, or reached through ".." leaves the podcast out and warns', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const outside = await mkdtemp(path.join(tmpdir(), 'cover-outside-'));
    try {
      await writeFile(
        path.join(outside, 'secret.png'),
        sizedImageBytes('png', 1400, 1400),
      );
      await mkdir(path.join(dir, 'assets/folder.png'), { recursive: true });
      await symlink(
        path.join(outside, 'secret.png'),
        path.join(dir, 'assets/link.png'),
      );
      await symlink(outside, path.join(dir, 'assets/linked-dir'));
      await addFile(
        dir,
        'other/elsewhere.png',
        sizedImageBytes('png', 1400, 1400),
      );
      for (const cover of [
        'assets/link.png',
        'assets/folder.png',
        'assets/linked-dir/secret.png',
        'other/elsewhere.png',
      ]) {
        await setPublication(dir, {
          listen: { enabled: true, podcast: { ...PODCAST, cover } },
        });
        const { buildInput, warnings } = await buildWithWarnings(dir);
        assert.deepEqual(
          /** @type {any} */ (buildInput).publication.listen,
          { enabled: true },
          cover,
        );
        assert.equal(warnings.length, 1, cover);
        assert.equal(warnings[0]?.code, 'PODCAST_COVER_UNUSABLE', cover);
        const echoed = JSON.stringify(warnings[0]);
        assert.equal(echoed.includes(dir), false, cover);
        assert.equal(echoed.includes(outside), false, cover);
      }
      // A path the schema itself refuses never reaches the file system: the
      // publication document is refused like any other malformed one.
      for (const cover of [
        'assets/../other/elsewhere.png',
        '../outside.png',
        '/etc/passwd',
        'assets\\cover.png',
      ]) {
        await assertPublicationRefused(dir, {
          listen: { enabled: true, podcast: { ...PODCAST, cover } },
        });
      }
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  } finally {
    await cleanup();
  }
});

test('a podcast cover over the image byte ceiling is left out and warns, and is not read whole', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    await declareAssetRoots(dir, ['assets']);
    const file = path.join(dir, 'assets/podcast-cover.png');
    await addFile(
      dir,
      'assets/podcast-cover.png',
      sizedImageBytes('png', 1400, 1400),
    );
    await truncate(file, 10 * 1024 * 1024 + 1);
    await setPublication(dir, { listen: { enabled: true, podcast: PODCAST } });
    const { buildInput, warnings } = await buildWithWarnings(dir);
    assert.deepEqual(/** @type {any} */ (buildInput).publication.listen, {
      enabled: true,
    });
    assert.equal(warnings[0]?.code, 'PODCAST_COVER_UNUSABLE');
  } finally {
    await cleanup();
  }
});

test('a podcast cover that is also an inventoried image keeps both entries, and the build input is the same on a second run', async () => {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const cover = sizedImageBytes('png', 1400, 1400);
    await declareAssetRoots(dir, ['assets']);
    await addFile(dir, 'assets/podcast-cover.png', cover);
    await addFile(dir, 'assets/logo.png', cover);
    await setAppearance(dir, { brandMark: 'assets/logo.png' });
    await setPublication(dir, { listen: { enabled: true, podcast: PODCAST } });
    const first = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    const second = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    assert.equal(
      first.publication.listen.podcast.cover.path,
      'assets/podcast-cover.png',
    );
    assert.deepEqual(first, second);
    assert.equal(
      JSON.stringify(first.publication),
      JSON.stringify(second.publication),
    );
  } finally {
    await cleanup();
  }
});

/**
 * Normalize a copy of the fixture repository whose only author file carries
 * `extensions`, and return the normalized author.
 *
 * @param {Record<string, unknown>} extensions the author file's extensions
 * @returns {Promise<Record<string, any>>} the author of the build input
 */
async function authorWithExtensions(extensions) {
  const { dir, cleanup } = await mutableFixtureCopy();
  try {
    const file = path.join(dir, 'gala/authors/jane-doe.json');
    const author = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...author, extensions }));
    const buildInput = /** @type {any} */ (
      await buildBuildInputFromRepository({ repositoryDirectory: dir })
    );
    return buildInput.authors[0];
  } finally {
    await cleanup();
  }
}

const FORMER_NAMES = 'com.galascribe.former-names';

test('an author file without the former-names extension builds no formerNames', async () => {
  assert.equal('formerNames' in (await authorWithExtensions({})), false);
});

test('an author file with only other extension keys builds no formerNames', async () => {
  const author = await authorWithExtensions({ 'com.example.other': ['Old'] });
  assert.equal('formerNames' in author, false);
});

test('former names reach the build input in order, as one end-to-end normalize', async () => {
  const author = await authorWithExtensions({
    [FORMER_NAMES]: ['Jane D.', 'J. Doe'],
  });
  assert.deepEqual(author.formerNames, ['Jane D.', 'J. Doe']);
  assert.equal(author.displayName, 'Jane Doe');
});

test('former names that are not a list are dropped', async () => {
  for (const value of ['Jane D.', { 0: 'Jane D.' }, 7, null]) {
    const author = await authorWithExtensions({ [FORMER_NAMES]: value });
    assert.equal('formerNames' in author, false);
  }
});

test('a duplicate former name and the current display name are dropped', async () => {
  const author = await authorWithExtensions({
    [FORMER_NAMES]: ['Jane D.', 'Jane Doe', 'Jane D.', 'J. Doe'],
  });
  assert.deepEqual(author.formerNames, ['Jane D.', 'J. Doe']);
});

test('over-long, non-string, blank, multi-line and non-NFC former names are dropped', async () => {
  const author = await authorWithExtensions({
    [FORMER_NAMES]: [
      'x'.repeat(121),
      7,
      null,
      '',
      '   ',
      'Two\nLines',
      'Café',
      'x'.repeat(120),
      'Jane D.',
    ],
  });
  assert.deepEqual(author.formerNames, ['x'.repeat(120), 'Jane D.']);
});

test('a list with no usable name builds no formerNames', async () => {
  const author = await authorWithExtensions({
    [FORMER_NAMES]: [7, '', 'Jane Doe'],
  });
  assert.equal('formerNames' in author, false);
});

test('only the newest 20 former names are kept', async () => {
  const names = Array.from({ length: 25 }, (_, n) => `Name ${n + 1}`);
  const author = await authorWithExtensions({ [FORMER_NAMES]: names });
  assert.deepEqual(author.formerNames, names.slice(5));
});
