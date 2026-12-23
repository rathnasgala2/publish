/**
 * The toolchain's generation-4 theme catalog: every cataloged theme may be selected,
 * each registry package agrees with `THEME_CATALOG`, a consistent build
 * renders its CSS, and a lock/appearance disagreement is refused with
 * `THEME_SELECTION_MISMATCH`.
 *
 * Resolution mirrors the sandbox (`scripts/sandbox-build.sh`):
 * `WORKSPACE_ROOT` points at the v2 sibling checkouts before any module that
 * reads it is imported.
 */

import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import './stub-sharing-fetch.js';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures/minimal-repository');
/** The theme the fixture repository selects (`gala/appearance.json`). */
const FIXTURE_THEME = '@rathnasgala2/theme-default';
const WORKSPACE_ROOT =
  process.env.WORKSPACE_ROOT ?? path.resolve(HERE, '../../../..');
process.env.WORKSPACE_ROOT = WORKSPACE_ROOT;

const {
  THEME_CATALOG,
  findThemeCatalogEntry,
  requireTemplateForTheme,
  requireThemeArtifact,
  themePackageNameOf,
  THEME_TEMPLATE_FLOORS,
} = await import('../src/theme-catalog.js');
const { ACTIVE_DIGEST_PROFILES } =
  await import('@rathnasgala2/schemas/digest-profiles');
const LOCK_DIGEST_PROFILE = /** @type {any} */ (ACTIVE_DIGEST_PROFILES.lock);
const { runBuild } = await import('../src/commands/build.js');
const { resolveThemeDirectory, ThemeResolutionError } =
  await import('../src/theme-bridge.js');
const { buildBuildInputFromRepository, RepositoryIntakeError } =
  await import('../src/normalize/repository-intake.js');

/**
 * @param {string} dir repository copy
 * @param {string} file repository-relative JSON file
 * @param {(doc: any) => void} mutate in-place edit
 * @returns {Promise<void>} resolves once written
 */
async function editJson(dir, file, mutate) {
  const target = path.join(dir, file);
  const doc = JSON.parse(await readFile(target, 'utf8'));
  mutate(doc);
  await writeFile(target, `${JSON.stringify(doc, null, 2)}\n`);
}

/**
 * @param {string} lockPackage package the lock names
 * @param {string} appearancePackage package appearance.json names
 * @returns {Promise<{dir: string, cleanup: () => Promise<void>}>} a fixture copy
 */
async function fixtureSelecting(lockPackage, appearancePackage) {
  const dir = await mkdtemp(path.join(tmpdir(), 'gala-theme-catalog-'));
  await cp(FIXTURE, dir, { recursive: true });
  const entry = /** @type {any} */ (findThemeCatalogEntry(lockPackage));
  await editJson(dir, 'gala.lock.json', (lock) => {
    lock.theme = { ...entry };
    lock.lockDigest = LOCK_DIGEST_PROFILE.digest(lock);
  });
  await editJson(dir, 'gala/appearance.json', (doc) => {
    doc.theme = `${appearancePackage}@^4.0.0`;
  });
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const TEMPLATE_VERSION = JSON.parse(
  await readFile(path.join(WORKSPACE_ROOT, 'template', 'package.json'), 'utf8'),
).version;

/**
 * The styling contract version the installed template publishes
 * (`contracts/theme-styling-contract.jcs`, canonical JSON). A theme whose
 * catalog `contractVersion` differs is refused by the template at the
 * asset stage with `THEME_CONTRACT_VERSION_MISMATCH`, whatever its package
 * version.
 */
const STYLING_CONTRACT_VERSION = JSON.parse(
  await readFile(
    path.join(
      WORKSPACE_ROOT,
      'template',
      'contracts',
      'theme-styling-contract.jcs',
    ),
    'utf8',
  ),
).contractVersion;

/**
 * @param {string} version a `major.minor.patch` version
 * @returns {number} a number that orders versions of one major
 */
function versionKey(version) {
  return version
    .split('.')
    .reduce((total, part) => total * 1000 + Number(part), 0);
}

/**
 * @param {string} range a `^major.minor.patch` theme `templateRange`
 * @returns {boolean} whether it admits the installed template release
 */
function admitsInstalledTemplate(range) {
  const floor = /^\^(\d+\.\d+\.\d+)$/u.exec(range)?.[1];
  return (
    floor !== undefined &&
    floor.split('.')[0] === TEMPLATE_VERSION.split('.')[0] &&
    versionKey(TEMPLATE_VERSION) >= versionKey(floor)
  );
}

test('the catalog is exactly the seven registry generation-4 theme packages', async () => {
  assert.deepEqual(THEME_CATALOG.map((entry) => entry.package).sort(), [
    '@rathnasgala2/theme-amaze',
    '@rathnasgala2/theme-default',
    '@rathnasgala2/theme-editorial',
    '@rathnasgala2/theme-flashy',
    '@rathnasgala2/theme-minimal',
    '@rathnasgala2/theme-storybook',
    '@rathnasgala2/theme-zebra',
  ]);
  for (const entry of THEME_CATALOG) {
    const directory = path.join(
      WORKSPACE_ROOT,
      entry.package.replace('@rathnasgala2/', ''),
    );
    const packageJson = JSON.parse(
      await readFile(path.join(directory, 'package.json'), 'utf8'),
    );
    const themeJson = JSON.parse(
      await readFile(path.join(directory, 'theme.json'), 'utf8'),
    );
    assert.equal(packageJson.name, entry.package);
    assert.equal(packageJson.version, entry.version);
    assert.equal(themeJson.contractVersion, entry.contractVersion);
    assert.ok(
      admitsInstalledTemplate(themeJson.templateRange),
      `${entry.package} templateRange ${themeJson.templateRange} admits template ${TEMPLATE_VERSION}`,
    );
    assert.ok(
      themeJson.palette && typeof themeJson.palette === 'object',
      `${entry.package} declares a palette`,
    );
    assert.match(entry.integrity, /^sha256:[0-9a-f]{64}$/u);
  }
  assert.equal(
    themePackageNameOf('@rathnasgala2/theme-editorial@^4.0.0'),
    '@rathnasgala2/theme-editorial',
  );
  assert.equal(
    themePackageNameOf('@rathnasgala2/theme-editorial'),
    '@rathnasgala2/theme-editorial',
  );
});

test('every catalog row names a registry release the lockfile resolves from the public registry', async () => {
  const lockfile = JSON.parse(
    await readFile(path.join(HERE, '../../../package-lock.json'), 'utf8'),
  );
  const fixtureLock = JSON.parse(
    await readFile(path.join(FIXTURE, 'gala.lock.json'), 'utf8'),
  );
  for (const catalogEntry of THEME_CATALOG) {
    assert.equal(catalogEntry.registry, 'https://registry.npmjs.org/');
    const installed = lockfile.packages[`node_modules/${catalogEntry.package}`];
    assert.equal(installed?.version, catalogEntry.version);
    assert.match(
      installed.resolved,
      new RegExp(
        `^https://registry\\.npmjs\\.org/${catalogEntry.package}/`,
        'u',
      ),
    );
    if (fixtureLock.theme.package === catalogEntry.package) {
      assert.equal(fixtureLock.theme.integrity, catalogEntry.integrity);
    }
  }
});

test('catalog admission binds every value and the exact six-member row shape', () => {
  const entry = THEME_CATALOG[0];
  assert.ok(entry !== undefined);
  assert.equal(requireThemeArtifact({ ...entry }, 'TEST_THEME_INVALID'), entry);

  for (const [member, tampered] of Object.entries({
    package: '@rathnasgala2/theme-unknown',
    version: '9.9.9',
    integrity: `sha256:${'f'.repeat(64)}`,
    registry: 'https://registry.invalid/',
    contractVersion: '9.9.9',
    compatibleWith: '^9.9.9',
  })) {
    assert.throws(
      () =>
        requireThemeArtifact(
          { ...entry, [member]: tampered },
          'TEST_THEME_INVALID',
        ),
      /TEST_THEME_INVALID/u,
      member,
    );
  }

  const { compatibleWith, ...incomplete } = entry;
  assert.throws(
    () => requireThemeArtifact(incomplete, 'TEST_THEME_INVALID'),
    /TEST_THEME_INVALID/u,
  );
  assert.throws(
    () =>
      requireThemeArtifact(
        { ...incomplete, compatibleWith, unapproved: true },
        'TEST_THEME_INVALID',
      ),
    /TEST_THEME_INVALID/u,
  );
});

test('repository intake rejects every schema-admitted catalog value drift before projection', async () => {
  for (const [member, tampered] of Object.entries({
    version: '9.9.9',
    integrity: `sha256:${'f'.repeat(64)}`,
    registry: 'https://registry.invalid/',
    contractVersion: '9.9.9',
    compatibleWith: '^9.9.9',
  })) {
    const { dir, cleanup } = await fixtureSelecting(
      FIXTURE_THEME,
      FIXTURE_THEME,
    );
    try {
      await editJson(dir, 'gala.lock.json', (lock) => {
        lock.theme[member] = tampered;
        lock.lockDigest = LOCK_DIGEST_PROFILE.digest(lock);
      });
      await assert.rejects(
        buildBuildInputFromRepository({ repositoryDirectory: dir }),
        /LOCK_THEME_IDENTITY_INVALID/u,
        member,
      );
    } finally {
      await cleanup();
    }
  }
});

for (const entry of THEME_CATALOG) {
  test(`build with ${entry.package} selected consistently renders that theme's CSS, or is refused at the template's styling contract`, async () => {
    const { dir, cleanup } = await fixtureSelecting(
      entry.package,
      entry.package,
    );
    const out = await mkdtemp(path.join(tmpdir(), 'gala-theme-out-'));
    try {
      const result = await runBuild({
        repositoryDirectory: dir,
        outputDirectory: path.join(out, 'output'),
        workDirectory: path.join(out, 'work'),
      });
      if (entry.contractVersion !== STYLING_CONTRACT_VERSION) {
        // The catalog row is admitted and resolves to the installed package
        // (no identity mismatch), but the template refuses its contract before
        // any site is rendered; the row builds once its release moves to the
        // template's styling contract.
        assert.equal(result.resultCode, 'UNSAFE_INPUT');
        assert.match(
          JSON.stringify(result.findings),
          /THEME_CONTRACT_VERSION_MISMATCH/u,
        );
        return;
      }
      assert.equal(
        result.resultCode,
        'SUCCESS',
        JSON.stringify(result.findings),
      );
      const installed = path.join(
        WORKSPACE_ROOT,
        entry.package.replace('@rathnasgala2/', ''),
      );
      for (const css of ['tokens.css', 'components.css']) {
        const rendered = await readFile(
          path.join(
            /** @type {string} */ (result.outputDirectory),
            'assets/theme',
            css,
          ),
        );
        assert.ok(
          rendered.equals(await readFile(path.join(installed, css))),
          `${css} must equal ${entry.package}'s own file`,
        );
      }
    } finally {
      await cleanup();
      await rm(out, { recursive: true, force: true });
    }
  });
}

test('appearance.json naming a different theme than the lock is refused with THEME_SELECTION_MISMATCH', async () => {
  const { dir, cleanup } = await fixtureSelecting(
    '@rathnasgala2/theme-editorial',
    '@rathnasgala2/theme-default',
  );
  try {
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      (/** @type {any} */ error) => {
        assert.ok(error instanceof RepositoryIntakeError);
        const finding = /** @type {any} */ (error.findings[0]);
        assert.equal(finding.code, 'THEME_SELECTION_MISMATCH');
        assert.match(finding.detail, /theme-default/u);
        assert.match(finding.detail, /theme-editorial/u);
        assert.match(finding.recovery, /Settings .* Appearance/u);
        return true;
      },
    );
    const out = await mkdtemp(path.join(tmpdir(), 'gala-theme-out-'));
    const result = await runBuild({
      repositoryDirectory: dir,
      outputDirectory: path.join(out, 'output'),
      workDirectory: path.join(out, 'work'),
    });
    assert.notEqual(result.resultCode, 'SUCCESS');
    assert.equal(
      /** @type {any} */ (result.findings[0]).code,
      'THEME_SELECTION_MISMATCH',
    );
    await rm(out, { recursive: true, force: true });
  } finally {
    await cleanup();
  }
});

test('intake rejects a lockDigest that does not authenticate the complete lock', async () => {
  const { dir, cleanup } = await fixtureSelecting(FIXTURE_THEME, FIXTURE_THEME);
  try {
    await editJson(dir, 'gala.lock.json', (lock) => {
      lock.lockDigest = `sha256:${'f'.repeat(64)}`;
    });
    await assert.rejects(
      buildBuildInputFromRepository({ repositoryDirectory: dir }),
      (/** @type {any} */ error) => {
        assert.ok(error instanceof RepositoryIntakeError);
        const finding = error.findings[0];
        assert.ok(finding !== undefined);
        assert.equal(finding.code, 'LOCK_DIGEST_MISMATCH');
        return true;
      },
    );
  } finally {
    await cleanup();
  }
});

const STORYBOOK = '@rathnasgala2/theme-storybook';

test('Storybook alone carries a renderer floor, and it is template 4.32.0 (the first renderer that draws the reader composition)', () => {
  assert.deepEqual(THEME_TEMPLATE_FLOORS, { [STORYBOOK]: '4.32.0' });
  for (const entry of THEME_CATALOG) {
    // No theme row carries a floor member; the lock row stays the six members.
    assert.equal(Object.keys(entry).length, 6);
  }
});

test('requireTemplateForTheme refuses a renderer below the floor, another major and a malformed version, and passes at or above it', () => {
  for (const older of [
    '4.31.0',
    '4.31.9',
    '4.0.0',
    '3.99.0',
    '5.0.0',
    '4.32',
    'x',
    undefined,
    4.32,
  ]) {
    assert.throws(
      () => requireTemplateForTheme(STORYBOOK, older, 'TEST_FLOOR'),
      /TEST_FLOOR: @rathnasgala2\/theme-storybook needs template 4\.32\.0 or newer/u,
      String(older),
    );
  }
  for (const fine of ['4.32.0', '4.32.1', '4.33.0', '4.100.0']) {
    requireTemplateForTheme(STORYBOOK, fine, 'TEST_FLOOR');
  }
  // A theme without a floor is never refused, whatever the renderer.
  requireTemplateForTheme(FIXTURE_THEME, '4.4.0', 'TEST_FLOOR');
  requireTemplateForTheme(FIXTURE_THEME, undefined, 'TEST_FLOOR');
});

test('intake refuses a Storybook lock that names a renderer older than 4.32.0, before any build, and admits 4.32.0 and any other theme on 4.31.0', async () => {
  for (const [themePackage, templateVersion, refused] of /** @type {const} */ ([
    [STORYBOOK, '4.31.0', true],
    [STORYBOOK, '4.4.0', true],
    [STORYBOOK, '4.32.0', false],
    [FIXTURE_THEME, '4.31.0', false],
  ])) {
    const { dir, cleanup } = await fixtureSelecting(themePackage, themePackage);
    try {
      await editJson(dir, 'gala.lock.json', (lock) => {
        lock.template.version = templateVersion;
        lock.lockDigest = LOCK_DIGEST_PROFILE.digest(lock);
      });
      if (refused) {
        await assert.rejects(
          buildBuildInputFromRepository({ repositoryDirectory: dir }),
          (/** @type {any} */ error) => {
            assert.ok(error instanceof RepositoryIntakeError);
            assert.equal(
              /** @type {any} */ (error.findings[0]).code,
              'LOCK_THEME_TEMPLATE_TOO_OLD',
            );
            assert.match(error.message, /needs template 4\.32\.0 or newer/u);
            assert.equal(
              /** @type {any} */ (error.findings[0]).evidence.templateVersion,
              templateVersion,
            );
            return true;
          },
          `${themePackage} ${templateVersion}`,
        );
        const out = await mkdtemp(path.join(tmpdir(), 'gala-theme-out-'));
        try {
          const result = await runBuild({
            repositoryDirectory: dir,
            outputDirectory: path.join(out, 'output'),
            workDirectory: path.join(out, 'work'),
          });
          assert.notEqual(result.resultCode, 'SUCCESS');
          assert.equal(
            /** @type {any} */ (result.findings[0]).code,
            'LOCK_THEME_TEMPLATE_TOO_OLD',
          );
        } finally {
          await rm(out, { recursive: true, force: true });
        }
      } else {
        await buildBuildInputFromRepository({ repositoryDirectory: dir });
      }
    } finally {
      await cleanup();
    }
  }
});

test('theme resolution refuses a Storybook theme when the renderer this build loads is older than 4.32.0, and resolves it at 4.32.0', async () => {
  const storybook = /** @type {any} */ (findThemeCatalogEntry(STORYBOOK));
  const templateRoot = await mkdtemp(path.join(tmpdir(), 'gala-template-'));
  const repositoryDirectory = await mkdtemp(
    path.join(tmpdir(), 'gala-theme-repo-'),
  );
  try {
    await writeFile(
      path.join(templateRoot, 'package.json'),
      JSON.stringify({ name: '@rathnasgala2/template', version: '4.31.0' }),
    );
    await assert.rejects(
      resolveThemeDirectory({
        repositoryDirectory,
        theme: storybook,
        templateRoot,
      }),
      (/** @type {any} */ error) => {
        assert.ok(error instanceof ThemeResolutionError);
        assert.equal(
          /** @type {any} */ (error.findings[0]).code,
          'THEME_TEMPLATE_TOO_OLD',
        );
        assert.equal(
          /** @type {any} */ (error.findings[0]).evidence
            .installedTemplateVersion,
          '4.31.0',
        );
        return true;
      },
    );
    // Another theme resolves under the same old renderer.
    const other = /** @type {any} */ (findThemeCatalogEntry(FIXTURE_THEME));
    assert.match(
      await resolveThemeDirectory({
        repositoryDirectory,
        theme: other,
        templateRoot,
      }),
      /theme-default$/u,
    );
    await writeFile(
      path.join(templateRoot, 'package.json'),
      JSON.stringify({ name: '@rathnasgala2/template', version: '4.32.0' }),
    );
    assert.match(
      await resolveThemeDirectory({
        repositoryDirectory,
        theme: storybook,
        templateRoot,
      }),
      /theme-storybook$/u,
    );
  } finally {
    await rm(templateRoot, { recursive: true, force: true });
    await rm(repositoryDirectory, { recursive: true, force: true });
  }
});
