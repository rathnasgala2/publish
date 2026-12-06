/**
 * The standalone build: the `--standalone` flag, the one option it adds to
 * the renderer call, and the findings that say which Galascribe-dependent
 * features it switched off.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  cp,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseCliOptions } from '../src/cli-options.js';
import {
  assertStandaloneOutputClean,
  assertStandaloneTemplate,
  countPollDocuments,
  StandaloneBuildError,
  standaloneFindings,
} from '../src/normalize/standalone.js';
import { templateSupportsStandalone } from '../src/template-bridge.js';
import { resolveWorkspaceSibling } from '../src/workspace-siblings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_REPOSITORY = path.join(HERE, 'fixtures/minimal-repository');
const BUILD_MODULE = path.resolve(HERE, '../src/commands/build.js');
const STUB_FETCH = path.join(HERE, 'stub-sharing-fetch.js');

test('parseCliOptions: --standalone is a value-less flag, off by default', () => {
  assert.equal(parseCliOptions([], '/cwd').standalone, false);
  assert.equal(parseCliOptions(['--standalone'], '/cwd').standalone, true);
});

test('parseCliOptions: --standalone does not swallow the flag after it', () => {
  const options = parseCliOptions(
    ['--standalone', '--repository', '/repo', '--output', '/out'],
    '/cwd',
  );
  assert.equal(options.standalone, true);
  assert.equal(options.repositoryDirectory, '/repo');
  assert.equal(options.outputDirectory, '/out');
  const last = parseCliOptions(['--repository', '/repo', '--standalone'], '/c');
  assert.equal(last.standalone, true);
  assert.equal(last.repositoryDirectory, '/repo');
});

test('parseCliOptions: --standalone with --content-mode candidate is refused with a code', () => {
  for (const argv of [
    ['--standalone', '--content-mode', 'candidate'],
    ['--content-mode', 'candidate', '--standalone'],
  ]) {
    assert.throws(
      () => parseCliOptions(argv, '/cwd'),
      /STANDALONE_CONTENT_MODE_INVALID/u,
    );
  }
  assert.equal(
    parseCliOptions(['--standalone', '--content-mode', 'publish'], '/cwd')
      .standalone,
    true,
  );
});

/**
 * @param {{interactions?: Record<string, unknown>, publication?: Record<string, unknown>, attribution?: Record<string, unknown> | undefined}} parts what to put in the build input
 * @returns {Record<string, unknown>} a normalized build input with only the members that matter here
 */
function buildInputWith({ interactions, publication, attribution }) {
  return {
    modules: interactions ? { interactions: { config: interactions } } : {},
    publication: publication ?? {},
    appearance: attribution ? { attribution } : {},
  };
}

const QUIET_ATTRIBUTION = { showMadeWith: false };

const ALL_ON = {
  interactions: {
    reactions: { enabled: true, definitions: [] },
    comments: { enabled: true, allowReplies: true, maxDepth: 2 },
    publicCounts: { reactions: true, comments: false },
    follows: { enabled: true },
  },
  publication: {
    newsletter: { mode: 'galascribe' },
    contactForm: { enabled: true },
  },
  attribution: QUIET_ATTRIBUTION,
};

test('standaloneFindings: one WARNING per Galascribe feature the repository has on', () => {
  const findings = standaloneFindings(buildInputWith(ALL_ON));
  assert.deepEqual(
    findings.map((finding) => finding.code),
    [
      'STANDALONE_REACTIONS_OFF',
      'STANDALONE_COMMENTS_OFF',
      'STANDALONE_PUBLIC_COUNTS_OFF',
      'STANDALONE_FOLLOWS_OFF',
      'STANDALONE_NEWSLETTER_OFF',
      'STANDALONE_CONTACT_FORM_OFF',
    ],
  );
  for (const finding of findings) {
    assert.equal(finding.severity, 'WARNING');
    assert.equal(finding.overridable, false);
    assert.match(finding.detail, /^[A-Z][^]*\.$/u);
    assert.ok(finding.recovery);
  }
  assert.equal(
    findings[1]?.detail,
    'Comments are turned off: they need Galascribe, and this site now builds without it.',
  );
});

test('standaloneFindings: a feature that is off or absent is not mentioned', () => {
  const none = standaloneFindings(
    buildInputWith({
      interactions: {
        reactions: { enabled: false, definitions: [] },
        comments: { enabled: false, allowReplies: false, maxDepth: 1 },
        publicCounts: { reactions: false, comments: false },
        follows: { enabled: false },
      },
      publication: {
        newsletter: { mode: 'link', url: 'https://example.com/join' },
        contactForm: { enabled: false },
      },
      attribution: QUIET_ATTRIBUTION,
    }),
  );
  assert.deepEqual(none, []);
  assert.deepEqual(
    standaloneFindings(buildInputWith({ attribution: QUIET_ATTRIBUTION })),
    [],
  );
  assert.deepEqual(
    standaloneFindings({ publication: null, modules: 'x' }).map((f) => f.code),
    ['STANDALONE_MADE_WITH_LINK_OFF'],
  );
});

test('standaloneFindings: each public-counts member and the follows count alone is enough', () => {
  for (const publicCounts of [
    { reactions: true, comments: false },
    { reactions: false, comments: true },
  ]) {
    const findings = standaloneFindings(
      buildInputWith({
        interactions: { publicCounts },
        attribution: QUIET_ATTRIBUTION,
      }),
    );
    assert.deepEqual(
      findings.map((finding) => finding.code),
      ['STANDALONE_PUBLIC_COUNTS_OFF'],
    );
  }
});

test('standaloneFindings: the footer link note is a WARNING unless the site already hides it', () => {
  for (const attribution of [undefined, {}, { showMadeWith: true }]) {
    const findings = standaloneFindings(buildInputWith({ attribution }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.code, 'STANDALONE_MADE_WITH_LINK_OFF');
    assert.equal(findings[0]?.severity, 'WARNING');
    assert.equal(
      findings[0]?.detail,
      'The "Made with Galascribe" link in the footer is removed: this site now builds without Galascribe.',
    );
  }
});

test('standaloneFindings: one poll finding with the document count, only when a poll exists', () => {
  const input = buildInputWith({ attribution: QUIET_ATTRIBUTION });
  assert.deepEqual(standaloneFindings(input, 0), []);
  const [finding, ...rest] = standaloneFindings(input, 3);
  assert.equal(rest.length, 0);
  assert.equal(finding?.code, 'STANDALONE_POLL_VOTING_OFF');
  assert.equal(finding?.severity, 'WARNING');
  assert.deepEqual(finding?.evidence, { feature: 'polls', count: 3 });
  assert.match(finding?.detail ?? '', /readers cannot vote/u);
});

test('countPollDocuments: counts published documents whose source has a poll fence', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'gala-poll-'));
  try {
    await mkdir(path.join(dir, 'content'));
    const files = {
      'content/a.md': 'text\n\n```poll\nQ?\n- a\n- b\n```\n',
      'content/b.md': 'no poll here, only ```poll inline\n',
      'content/c.md': '```poll\nQ?\n```\n',
      'content/d.md': '```pollster\nx\n```\n',
    };
    for (const [name, text] of Object.entries(files)) {
      await writeFile(path.join(dir, name), text);
    }
    const doc = (/** @type {string} */ name, status = 'published') => ({
      sourcePath: `content/${name}.md`,
      frontmatter: { status },
    });
    const input = {
      content: [
        doc('a'),
        doc('b'),
        doc('c', 'archived'),
        doc('d'),
        doc('missing'),
        { sourcePath: '../escape.md', frontmatter: { status: 'published' } },
      ],
    };
    assert.equal(await countPollDocuments(input, dir), 1);
    assert.equal(await countPollDocuments({}, dir), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('assertStandaloneTemplate: refuses an unsupported template with a coded failure', () => {
  assert.doesNotThrow(() => assertStandaloneTemplate(true));
  assert.throws(
    () => assertStandaloneTemplate(false),
    (/** @type {any} */ error) =>
      error instanceof StandaloneBuildError &&
      error.findings[0]?.code === 'STANDALONE_TEMPLATE_UNSUPPORTED',
  );
  assert.equal(templateSupportsStandalone({}), false);
  assert.equal(
    templateSupportsStandalone({ STANDALONE_RENDER_SUPPORTED: 'yes' }),
    false,
  );
  assert.equal(
    templateSupportsStandalone({ STANDALONE_RENDER_SUPPORTED: true }),
    true,
  );
});

test('assertStandaloneOutputClean: refuses reader scripts by prefix and data-api-origin in html, listing at most ten paths', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'gala-output-'));
  try {
    await mkdir(path.join(dir, 'assets'));
    await writeFile(path.join(dir, 'index.html'), '<p>galascribe.com ok</p>');
    await writeFile(path.join(dir, 'assets/site.js'), 'x');
    await assertStandaloneOutputClean(dir);

    await writeFile(path.join(dir, 'assets/gala-counts-v9.js'), 'x');
    await writeFile(path.join(dir, 'post.html'), '<div data-api-origin="x">');
    for (let index = 0; index < 12; index += 1) {
      await writeFile(path.join(dir, `page${index}.html`), 'data-api-origin=');
    }
    await assert.rejects(
      assertStandaloneOutputClean(dir),
      (/** @type {any} */ error) => {
        const [finding] = error.findings;
        assert.equal(finding.code, 'STANDALONE_OUTPUT_NOT_CLEAN');
        assert.equal(finding.evidence.paths.length, 10);
        assert.equal(finding.evidence.count, 14);
        assert.ok(finding.evidence.paths.includes('assets/gala-counts-v9.js'));
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * Build a workspace root whose `template` is the real template with only
 * `renderPublication` wrapped: the wrapper writes the options it was given
 * to `optionsFile`, then calls the real renderer without `standalone` (the
 * installed template does not know the option). `supported` adds the
 * `STANDALONE_RENDER_SUPPORTED` export; `leak` makes the wrapper add a
 * reader script to the output after rendering.
 *
 * @param {string} root the new workspace root
 * @param {string} optionsFile where the wrapper records the options
 * @param {{supported?: boolean, leak?: boolean}} [behaviour] what the stub does
 * @returns {Promise<void>} resolves when the root is ready
 */
async function writeSpyWorkspace(root, optionsFile, behaviour = {}) {
  const realTemplate = resolveWorkspaceSibling('template');
  const realRoot = path.dirname(realTemplate);
  for (const name of await readdir(realRoot)) {
    // The theme resolver stats a directory without following links, so the
    // themes are copied; nothing else needs to be a real directory.
    if (name.startsWith('theme-')) {
      await cp(path.join(realRoot, name), path.join(root, name), {
        recursive: true,
      });
    } else if (name !== 'template') {
      await symlink(path.join(realRoot, name), path.join(root, name));
    }
  }
  await mkdir(path.join(root, 'template/src/core'), { recursive: true });
  await writeFile(
    path.join(root, 'template/package.json'),
    await readFile(path.join(realTemplate, 'package.json')),
  );
  const realEntry = pathToFileURL(
    path.join(realTemplate, 'src/core/index.js'),
  ).href;
  await writeFile(
    path.join(root, 'template/src/core/index.js'),
    [
      `import { mkdirSync, writeFileSync } from 'node:fs';`,
      `import { renderPublication as real } from ${JSON.stringify(realEntry)};`,
      `export * from ${JSON.stringify(realEntry)};`,
      // Always declared here: a local export shadows the same name coming
      // through `export *`, so the stub decides the marker whatever template
      // version is installed. `undefined` models a template that predates
      // the marker (the check is `=== true`).
      behaviour.supported
        ? 'export const STANDALONE_RENDER_SUPPORTED = true;'
        : 'export const STANDALONE_RENDER_SUPPORTED = undefined;',
      `export async function renderPublication(buildInput, options) {`,
      `  writeFileSync(${JSON.stringify(optionsFile)}, JSON.stringify(Object.keys(options)));`,
      `  const { standalone, ...rest } = options;`,
      `  const rendered = await real(buildInput, rest);`,
      behaviour.leak
        ? `  mkdirSync(options.outputDirectory + '/assets', { recursive: true });\n  writeFileSync(options.outputDirectory + '/assets/gala-interactions-v2.js', 'x');`
        : '',
      `  return rendered;`,
      `}`,
      '',
    ].join('\n'),
  );
}

/**
 * @param {string} root the spy workspace root
 * @param {string} tmp scratch directory for output and work
 * @param {boolean | undefined} standalone the option to hand `runBuild`
 * @returns {{resultCode: string, findings: {code: string, severity: string}[]}}
 *   the build result
 */
function runSpiedBuild(root, tmp, standalone) {
  const script = [
    `import { runBuild } from ${JSON.stringify(pathToFileURL(BUILD_MODULE).href)};`,
    `const result = await runBuild({`,
    `  repositoryDirectory: ${JSON.stringify(FIXTURE_REPOSITORY)},`,
    `  outputDirectory: ${JSON.stringify(path.join(tmp, 'output'))},`,
    `  workDirectory: ${JSON.stringify(path.join(tmp, 'work'))},`,
    standalone === undefined ? '' : `  standalone: ${standalone},`,
    `});`,
    `process.stdout.write(JSON.stringify({`,
    `  resultCode: result.resultCode, findings: result.findings }));`,
  ].join('\n');
  const out = execFileSync(
    process.execPath,
    ['--import', STUB_FETCH, '--input-type=module', '-e', script],
    { env: { ...process.env, WORKSPACE_ROOT: root }, encoding: 'utf8' },
  );
  return JSON.parse(out);
}

/**
 * @param {{supported?: boolean, leak?: boolean}} behaviour the stub's behaviour
 * @param {(context: {root: string, tmp: string, optionsFile: string}) => Promise<void>} body the test body
 * @returns {Promise<void>} resolves after cleanup
 */
async function withSpy(behaviour, body) {
  const tmp = await mkdtemp(path.join(tmpdir(), 'gala-standalone-'));
  try {
    const root = path.join(tmp, 'root');
    await mkdir(root);
    const optionsFile = path.join(tmp, 'options.json');
    await writeSpyWorkspace(root, optionsFile, behaviour);
    await body({ root, tmp, optionsFile });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * @param {{findings: {code: string}[]}} result a build result
 * @returns {string[]} its finding codes
 */
const codesOf = (result) => result.findings.map((finding) => finding.code);

test('runBuild: standalone true reaches the renderer; unset leaves the options exactly as before and runs neither check', async () => {
  // The default stub has no STANDALONE_RENDER_SUPPORTED, so a non-standalone
  // build passing proves the support check is not run; the leaking stub proves
  // the output check is not run either.
  await withSpy({ leak: true }, async ({ root, tmp, optionsFile }) => {
    const plain = runSpiedBuild(root, tmp, undefined);
    assert.equal(plain.resultCode, 'SUCCESS', JSON.stringify(plain.findings));
    const plainKeys = JSON.parse(await readFile(optionsFile, 'utf8'));
    assert.ok(!plainKeys.includes('standalone'));
    assert.deepEqual(
      codesOf(plain).filter((code) => code.startsWith('STANDALONE_')),
      [],
    );
    const off = runSpiedBuild(root, tmp, false);
    assert.equal(off.resultCode, 'SUCCESS');
    assert.deepEqual(
      JSON.parse(await readFile(optionsFile, 'utf8')),
      plainKeys,
    );
  });
  await withSpy({ supported: true }, async ({ root, tmp, optionsFile }) => {
    const plain = runSpiedBuild(root, tmp, undefined);
    const plainKeys = JSON.parse(await readFile(optionsFile, 'utf8'));
    const result = runSpiedBuild(root, tmp, true);
    assert.equal(result.resultCode, 'SUCCESS', JSON.stringify(result.findings));
    const keys = JSON.parse(await readFile(optionsFile, 'utf8'));
    assert.deepEqual(
      keys.filter((/** @type {string} */ key) => key !== 'standalone'),
      plainKeys,
    );
    assert.ok(keys.includes('standalone'));
    assert.ok(codesOf(result).includes('STANDALONE_MADE_WITH_LINK_OFF'));
    assert.equal(plain.resultCode, 'SUCCESS');
  });
});

test('runBuild: a template without the support export is refused before renderPublication is called', async () => {
  await withSpy({}, async ({ root, tmp, optionsFile }) => {
    const result = runSpiedBuild(root, tmp, true);
    assert.notEqual(result.resultCode, 'SUCCESS');
    assert.deepEqual(codesOf(result), ['STANDALONE_TEMPLATE_UNSUPPORTED']);
    assert.equal(existsSync(optionsFile), false);
  });
});

test('runBuild: a supporting template that still emits a reader script is refused by the output check', async () => {
  await withSpy({ supported: true, leak: true }, async ({ root, tmp }) => {
    const result = runSpiedBuild(root, tmp, true);
    assert.notEqual(result.resultCode, 'SUCCESS');
    assert.deepEqual(codesOf(result), ['STANDALONE_OUTPUT_NOT_CLEAN']);
  });
});
