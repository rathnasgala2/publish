/**
 * The standalone build: the `--standalone` flag, the one option it adds to
 * the renderer call, and the findings that say which Galascribe-dependent
 * features it switched off.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
import { standaloneFindings } from '../src/normalize/standalone.js';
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
    ['STANDALONE_MADE_WITH_LINK'],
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

test('standaloneFindings: the footer link is an ADVISORY unless the site already hides it', () => {
  for (const attribution of [undefined, {}, { showMadeWith: true }]) {
    const findings = standaloneFindings(buildInputWith({ attribution }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.code, 'STANDALONE_MADE_WITH_LINK');
    assert.equal(findings[0]?.severity, 'ADVISORY');
  }
});

/**
 * Build a workspace root whose `template` is the real template with only
 * `renderPublication` wrapped: the wrapper writes the options it was given
 * to `optionsFile`, then calls the real renderer without `standalone` (the
 * installed template does not know the option).
 *
 * @param {string} root the new workspace root
 * @param {string} optionsFile where the wrapper records the options
 * @returns {Promise<void>} resolves when the root is ready
 */
async function writeSpyWorkspace(root, optionsFile) {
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
      `import { writeFileSync } from 'node:fs';`,
      `import { renderPublication as real } from ${JSON.stringify(realEntry)};`,
      `export * from ${JSON.stringify(realEntry)};`,
      `export async function renderPublication(buildInput, options) {`,
      `  writeFileSync(${JSON.stringify(optionsFile)}, JSON.stringify(Object.keys(options)));`,
      `  const { standalone, ...rest } = options;`,
      `  return real(buildInput, rest);`,
      `}`,
      '',
    ].join('\n'),
  );
}

/**
 * @param {string} root the spy workspace root
 * @param {string} tmp scratch directory for output and work
 * @param {boolean | undefined} standalone the option to hand `runBuild`
 * @returns {string[]} the finding codes of the build result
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
  const result = JSON.parse(out);
  assert.equal(result.resultCode, 'SUCCESS', JSON.stringify(result.findings));
  return result.findings.map((/** @type {{code: string}} */ f) => f.code);
}

test('runBuild: standalone true reaches the renderer; unset leaves the options exactly as before', async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'gala-standalone-'));
  try {
    const root = path.join(tmp, 'root');
    await mkdir(root);
    const optionsFile = path.join(tmp, 'options.json');
    await writeSpyWorkspace(root, optionsFile);

    const plain = runSpiedBuild(root, tmp, undefined);
    const plainKeys = JSON.parse(await readFile(optionsFile, 'utf8'));
    assert.ok(!plainKeys.includes('standalone'));
    assert.deepEqual(
      plain.filter((code) => code.startsWith('STANDALONE_')),
      [],
    );

    runSpiedBuild(root, tmp, false);
    assert.deepEqual(
      JSON.parse(await readFile(optionsFile, 'utf8')),
      plainKeys,
    );

    const standalone = runSpiedBuild(root, tmp, true);
    const standaloneKeys = JSON.parse(await readFile(optionsFile, 'utf8'));
    assert.deepEqual(
      standaloneKeys.filter(
        (/** @type {string} */ key) => key !== 'standalone',
      ),
      plainKeys,
    );
    assert.ok(standaloneKeys.includes('standalone'));
    // The fixture has no attribution member, so the footer link is on.
    assert.ok(standalone.includes('STANDALONE_MADE_WITH_LINK'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
