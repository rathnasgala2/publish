/**
 * Author-repository intake and normalization: build one validated
 * `urn:gala:schema:build-input:2.0.0` document from a repository directory
 * (S2-T20 deliverable (1)).
 *
 * The author-repository layout **is** authoritatively specified: DEC-006
 * "Portable repository, content, extension and local-tool contract" fixes
 * exactly two paths with format-level special meaning — the discovery
 * bootstrap `gala/repository.json` and the committed resolver output
 * `gala.lock.json` — and documents a *recommended* (not required) tree for
 * everything else, which this module follows:
 *
 * ```text
 * <repositoryDirectory>/
 *   gala/
 *     repository.json        # repository:2.0.0 (the fixed discovery path)
 *     publication.json        # publication:2.0.0
 *     navigation.json          # navigation:2.0.0
 *     appearance.json            # appearance:2.0.0
 *     authors/*.json               # one author:2.0.0 document per file
 *   gala.lock.json                   # lock:2.0.0 (the fixed lockfile path)
 *   content/*.md                       # bounded YAML frontmatter + Markdown
 *   gala/theme-pages/about.md          # the About page: a content document
 * ```
 *
 * `repository.json`'s own `publication`/`navigation`/`appearance` fields
 * still carry the actual repository-relative paths (DEC-006: "Everything
 * else ... is referenced from the bootstrap manifest using
 * repository-relative paths"); this module reads whatever those fields
 * name, and the fixture/test repositories under `test/fixtures/` point them
 * at the recommended `gala/`-nested locations above.
 *
 * Each `content/*.md` file is UTF-8 Markdown with a bounded YAML
 * frontmatter block (DEC-006: "Content uses UTF-8 Markdown with a bounded
 * YAML frontmatter block"; a JSON-fence alternative was explicitly
 * considered and rejected — "Rejected initially. Supporting JSON/YAML/TOML
 * variants for the same record multiplies parsers ... JSON configuration
 * plus constrained YAML frontmatter supplies one deterministic contract").
 * The frontmatter block is delimited by `---` fence lines (the near-
 * universal Markdown-frontmatter convention DEC-006 does not itself
 * relitigate) and parsed by `frontmatter.js`'s constrained YAML parser —
 * pinned `yaml` 2.9.0, YAML 1.2 core schema, with anchors, aliases, merge
 * keys, duplicate keys, non-string keys and non-finite numbers all rejected
 * before the parsed frontmatter is schema-validated against
 * `content-frontmatter:2.0.0`:
 *
 * ```text
 * ---
 * schemaId: urn:gala:schema:content-frontmatter:2.0.0
 * ...
 * ---
 * # Heading
 *
 * Authored Markdown body.
 * ```
 *
 * Every authored document is schema-validated with
 * `@rathnasgala2/schemas`' `validateGalaDocument` before use (fail closed,
 * before any normalization proceeds). Every authored Markdown body is
 * normalized exactly once through `template`'s `normalizeAuthoredMarkdown`
 * (DEC-097 section 5's division of labour: `renderableBody.body` must
 * already be render-policy-conformant HTML by the time it reaches
 * `renderPublication`).
 *
 * **Documented scope reductions** (this package's own, not a DEC-006/
 * DEC-097 shortfall): `repository.json`'s `contentRoots`/
 * `generatedSourceRoots` globs are schema-validated but not evaluated as
 * globs — every `content/*.md` file is read directly, sorted by file name;
 * `publication.profile`/`footerCard`, `publication.contactRef` and
 * `appearance` font assets are not supported (a
 * fixture that sets any of them is rejected with a typed finding rather than
 * silently dropped); `placements` is always empty and `modules` carries only
 * `interactions` (read from `<repository.json "modules">/interactions.json`
 * when that file exists), `analytics` and `ads` (read from
 * `<repository.json "modules">/analytics.json` and `ads.json` when those files exist),
 * matching S2's closed scope. A future task that needs the fuller author-repository
 * surface should replace this module rather than extend it ad hoc.
 *
 * **Content media** (`content-media.js`): every repository file that a
 * document body image (`![alt](path)`) or a front matter `hero.path` names
 * is checked (a path from the repository root, under an `assetRoots` entry,
 * a regular file, a PNG/JPEG/WebP/AVIF/GIF image, within the media limits)
 * and digested; the bytes stay on disk for the template's media pipeline. A
 * body image becomes an entry `{path, sourceDigest, mediaType, byteLength}`
 * of its document's `content[].media[]`, which is what the renderer resolves
 * the body's `<img src>` against; a hero becomes
 * `frontmatter.hero = {file: {path, sourceDigest}, alt, role}`. An unusable
 * reference fails the build with `MEDIA_REFERENCE_UNRESOLVED`, an over-limit
 * one with `MEDIA_LIMIT_EXCEEDED`. Only documents that are part of the build
 * are looked at.
 *
 * **Single-file images** (schemas 3.12.0): `publication.defaultImageRef`
 * becomes `publication.defaultImage`, `appearance.brandMark`/`wordmark` become
 * `appearance.brandMark`/`wordmark`, author `avatarRef` becomes
 * `authors[].avatar` (stem `AUTHOR_AVATAR`), and content `socialImageRef` becomes
 * `frontmatter.socialImage`, each `{path, sourceDigest}`. They are checked by
 * the same code as a hero (a path from the repository root, under an asset
 * root, a regular file, a raster image within the limits; SVG is refused) but
 * fail with a code of their own: `PUBLICATION_DEFAULT_IMAGE_*`,
 * `APPEARANCE_BRAND_MARK_*`, `APPEARANCE_WORDMARK_*` or
 * `CONTENT_SOCIAL_IMAGE_*`, ending `_MISSING`, `_UNSUPPORTED_TYPE` or
 * `_UNRESOLVED`. `publication.crawlers`, `publication.listing`, `publication.aiRights`,
 * `publication.performance`, content `seo` and content `deleteDate` are copied
 * through (the build-input schema validates their members).
 *
 * **Appearance attribution**: `appearance.json`'s optional `attribution`
 * (`{showMadeWith}`) is copied into the build-input appearance; absent stays
 * absent.
 *
 * **Appearance picture colour**: `appearance.json`'s optional `mediaColor`
 * (`theme` or `original`, schemas 3.72.0) is copied into the build-input
 * appearance; absent stays absent, and the renderer then keeps the theme's own
 * treatment of pictures.
 *
 * **Appearance tokens**: `appearance.json`'s `tokens` (`semanticTokens`, schemas
 * 3.10.0: optional `accent`, `canvas`, `text`, each `{light, dark}`) is copied
 * into the build-input appearance after schema validation; `{}` stays `{}`
 * (the theme's default palette). The template derives and checks the palette.
 *
 * **Staggered release** (schemas 3.19.0): a content file may carry the
 * optional `publishAfter` member (`YYYY-MM-DD`, a `status: draft` marker the
 * API writes). Intake validates its shape only; `normalizeContentFrontmatter`
 * copies an explicit list of members, so the value never reaches the
 * build-input or the template, on a draft (never built in publish mode) or on a
 * published file.
 *
 * **Theme pages**: the About page is the content document
 * `gala/theme-pages/about.md`, read in the same pass as `content/*.md` with the
 * same split, parse and validation (its `sourcePath` is the theme-pages path,
 * placed after the `content/` documents). It is mandatory: a missing file is
 * `THEME_PAGE_MISSING`, which fails closed; `REPOSITORY_CONTENT_EMPTY` stays
 * about `content/`. The Terms and Privacy bodies live beside it in
 * `gala/theme-pages/`.
 *
 * **Policy pages** (schemas 3.16.0): `publication.json`'s optional `policies`
 * (`{terms, privacy}`, each `{title, body}` where `body` is the repository path
 * of a Markdown file) becomes `build-input.policies`, each page
 * `{title, body: <renderableBody>}`. Each file is read whole (it is not a
 * content record: no front matter, never in `content[]`, never an edition
 * source) and normalized by the same `normalizeAuthoredMarkdown`, render
 * policy identity, `text/html` media type and digests as a content body; the
 * body's `sourcePath` is the path as authored. Every unusable page is reported
 * together, each finding's `evidence` carrying `policy` and `path`:
 * `POLICY_BODY_MISSING` (the path does not exist, or is not a regular file; a
 * symbolic link is never accepted as the file itself),
 * `POLICY_BODY_UNSUPPORTED_TYPE` (the name does not end in `.md`, or the real
 * location of the file, after following symbolic links, is outside the
 * repository root), `POLICY_BODY_TOO_LARGE` (more than 131072 bytes, the API's
 * reader cap, which the contract carries as the same limit; `evidence` adds
 * `bytes` and `maxBytes`), `POLICY_BODY_EMPTY` (empty or whitespace only: the
 * GET contract requires a body of at least one character) and
 * `POLICY_BODY_IMAGE_UNSUPPORTED` (the rendered body contains an `<img>`
 * element, `evidence.images` counting them; a policy body has no media
 * inventory). The schema requires `body` to end in `.md` and refuses any other
 * name first, as a schema failure naming `publication.json`, so the intake's
 * own `.md` check is defence in depth. Without `policies` there is no
 * `policies` member.
 *
 * **Audience settings** (schemas 3.22.0): `publication.json`'s optional
 * `sharing` (`{targets}`), `newsletter` (the link or Galascribe union) and
 * `contactForm` (`{enabled, fields}`) are copied into `build-input.publication`
 * as authored, member by member (the copy is an explicit allow-list, so a member
 * the schema does not know is refused by the schema, never copied). The optional
 * `interactions.json` `follows` member rides inside the embedded interactions
 * config. When `publication.json` has a `contactForm`, the optional
 * `gala/theme-pages/contact.md` is read whole (plain Markdown like a policy
 * body: no front matter, never in `content[]`) and becomes
 * `contactForm.intro`, a `renderableBody` normalized exactly like a policy body
 * (so it joins the source closure through its `sourcePath` and `sourceDigest`).
 * An absent or whitespace-only file leaves no `intro` and the template shows its
 * default text; a file with no `contactForm` beside it is left unread. An
 * unusable file is reported as `CONTACT_INTRO_UNSUPPORTED_TYPE` (not a regular
 * `.md` file inside the repository), `CONTACT_INTRO_MISSING` (a dangling or
 * non-regular entry), `CONTACT_INTRO_TOO_LARGE` (more than 131072 bytes) or
 * `CONTACT_INTRO_IMAGE_UNSUPPORTED` (the rendered body contains an `<img>`
 * element; the page body has no media inventory).
 *
 * **Listen** (schemas 3.26.0): `publication.json`'s optional `listen`
 * (`{enabled}`) becomes `build-input.publication.listen`, always present
 * (`{enabled: false}` when the member is absent). An article's optional front
 * matter `listen` (`{audio, durationSeconds, format}`) becomes
 * `content[].frontmatter.listen`, with `audio` replaced by the checked file,
 * `{sourcePath, mediaType, bytes, sha256}` (`content-media.js`,
 * `resolveListenAudio`: under an `assetRoots` entry, a regular file, MP3 or M4A
 * by its bytes, a name that agrees with them, at most 25 MiB a file and 512
 * MiB a publication, counted apart from the images). A post without the member
 * has no `listen`. A problem is reported with the image codes,
 * `MEDIA_REFERENCE_UNRESOLVED` or `MEDIA_LIMIT_EXCEEDED`, and
 * `evidence.pointer` `/listen/audio`, together with any image problem.
 *
 * **Podcast feed** (schemas 3.53.0, template 4.19.0): `listen.podcast`
 * (`{enabled, category, explicit, cover, description?, ownerEmail?}`) becomes
 * `build-input.publication.listen.podcast` with `cover` replaced by the
 * resolved file `{path, sourceDigest}` (a single-file image like the brand
 * mark, so it joins the media inventory and the repository digest). The cover
 * is judged first: it must be a PNG or JPEG by its bytes, square, 1400 to 3000
 * pixels a side (the template's rule, read from the file header), and of a
 * structure the template's decoders read (see `readImageSize`). The text
 * members must pass the template's narrower rules (`podcastTextProblem`). With the
 * feed on, a cover that is absent or fails that judgement does not fail the
 * publish: the `podcast` member is left out, so the site builds without
 * `/feed/podcast.xml`, and one `PODCAST_COVER_UNUSABLE` (or, for the text members, `PODCAST_SETTING_UNUSABLE`) WARNING reaches the
 * build result's findings. With Listen or the podcast off the member rides
 * along when the file resolves as an image and is left out silently when not
 * (the schema requires the cover's digest). The front matter keys
 * `newsletterTag` and `newsletterSubjectB` (schemas 3.53.0) are read by the
 * platform's API from the repository and are not copied into the build input.
 *
 * **After-post action** (schemas 3.56.0): `publication.json`'s optional
 * `postAction` and an article's optional `action` front-matter key are copied
 * as authored. `follows.publicCount` rides inside the embedded interactions
 * config.
 *
 * **Parity members** (schemas 3.32.0, template 4.14.0): `publication.json`'s
 * optional `recommendations` (at most 24 of `{url, title, description?,
 * addedOn?}`) is copied member by member into `build-input.publication`. The
 * `newsletter` object is copied whole, so its Galascribe-mode `welcome`
 * (`{subject, body}`) and `afterSignupUrl` ride with it, and the
 * `interactions.json` config is embedded whole, so its `comments.likes` does
 * too; the schemas refuse any member they do not know before anything is
 * copied. A `file` block in a document body (a fenced block with info string
 * `file`, key `path`) names a PDF that is checked like an image
 * (`content-media.js`, `resolveContentFiles`: under an `assetRoots` entry, a
 * regular file, `.pdf` by name and `%PDF-` by its bytes, at most 10 MiB) and
 * becomes an entry of that document's `media[]` with `mediaType`
 * `application/pdf`, which the template's `media/content-files.js` resolves
 * the block against. A problem is reported with the image codes,
 * `MEDIA_REFERENCE_UNRESOLVED` or `MEDIA_LIMIT_EXCEEDED`, and
 * `evidence.origin` `file`, together with any image or audio problem.
 *
 * **Prism editions** (`content-editions.js`): a `kind: edition` document is
 * kept only when the article it is `of` is part of the build and its
 * `edition.sourceDigest` still equals the digest of that article's body;
 * otherwise it is left out with an `EDITION_SOURCE_MISSING` or
 * `EDITION_STALE` warning (see `options.warnings`). A kept edition carries
 * its `edition` front matter into the build input.
 *
 * @module
 */

import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

import { ACTIVE_DIGEST_PROFILES } from '@rathnasgala2/schemas/digest-profiles';

import { assertValidDocument, validateGalaDocument } from '../schema.js';
import { listRepositoryFiles, readFileWithDigest } from '../fs-util.js';
import {
  currentRenderPolicyIdentity,
  importTemplatePublicEntry,
} from '../template-bridge.js';
import { destinationCapabilitiesFromLock } from './destination-capabilities.js';
import { resolveBuildEpoch, resolveSourceRevision } from './source-revision.js';
import { parseConstrainedYamlFrontmatter } from './frontmatter.js';
import { REPOSITORY_ROOT_DOMAIN } from '../constants.js';
import {
  requireTemplateForTheme,
  requireThemeArtifact,
  themePackageNameOf,
} from '../theme-catalog.js';
import {
  findFileBlockSources,
  findImageSources,
  judgePodcastCover,
  mergeMediaEntries,
  resolveContentFiles,
  resolveListenAudio,
  resolveMediaReferences,
} from './content-media.js';
import { evaluateEditions } from './content-editions.js';
import { resolveSharing, SHARING_FILE_ENV } from './sharing.js';

const SCHEMA = Object.freeze({
  repository: 'urn:gala:schema:repository:2.0.0',
  lock: 'urn:gala:schema:lock:2.0.0',
  publication: 'urn:gala:schema:publication:2.0.0',
  author: 'urn:gala:schema:author:2.0.0',
  navigation: 'urn:gala:schema:navigation:2.0.0',
  appearance: 'urn:gala:schema:appearance:2.0.0',
  contentFrontmatter: 'urn:gala:schema:content-frontmatter:2.0.0',
  buildInput: 'urn:gala:schema:build-input:2.0.0',
  interactionsConfig: 'urn:gala:schema:interactions-config:2.0.0',
  analyticsConfig: 'urn:gala:schema:analytics-config:2.0.0',
  adsConfig: 'urn:gala:schema:ads-config:2.0.0',
});

const DEFAULT_INTERACTIONS_API_ORIGIN = 'https://api.galascribe.com';
const DEFAULT_INTERACTIONS_APP_ORIGIN = 'https://app.galascribe.com';

const LOCK_DIGEST_PROFILE = requireDigestProfile('lock');

/**
 * @param {string} name exported Schema digest-profile name
 * @returns {{digest: (value: unknown) => string}} the required profile
 */
function requireDigestProfile(name) {
  const profile = ACTIVE_DIGEST_PROFILES[name];
  if (profile === undefined) {
    throw new Error(
      `REPOSITORY_INTAKE_DIGEST_PROFILE_MISSING: @rathnasgala2/schemas/digest-profiles exports no ${name} profile`,
    );
  }
  return profile;
}

/** A typed intake failure: the author repository does not satisfy this package's documented convention or a referenced schema. */
export class RepositoryIntakeError extends Error {
  /**
   * @param {string} message human-readable summary
   * @param {readonly import('../types.js').PublishActionFinding[]} findings typed findings
   */
  constructor(message, findings = []) {
    super(message);
    this.name = 'RepositoryIntakeError';
    this.findings = Object.freeze([...findings]);
  }
}

/** The mandatory About page: a content document in the theme-pages folder. */
const THEME_PAGE_ABOUT_PATH = 'gala/theme-pages/about.md';

/** The optional contact form intro: plain Markdown in the theme-pages folder. */
const THEME_PAGE_CONTACT_PATH = 'gala/theme-pages/contact.md';

/**
 * @param {string} code stable finding code
 * @param {string} detail human-readable detail
 * @param {Record<string, unknown>} [evidence] optional evidence
 * @returns {import('../types.js').PublishActionFinding} one typed
 *   finding, matching this package's shared finding shape (see `result.js`)
 */
function sourceFinding(code, detail, evidence) {
  return {
    code,
    severity: 'SOURCE_ERROR',
    detail,
    recovery: 'Fix the referenced author-repository file and retry.',
    overridable: false,
    ...(evidence ? { evidence } : {}),
  };
}

/**
 * Project a `lock.json` package/publisher entry (which may carry extra
 * `lockedPackage`/`lockedTemplate` fields such as `contractVersion`,
 * `compatibleWith` or `templateModules`) down to the exact four-field
 * `packageIdentity` shape `build-input.packages` requires.
 *
 * @param {{package: string, version: string, integrity: string, registry: string}} entry
 *   a lock.json package entry
 * @returns {{package: string, version: string, integrity: string, registry: string}}
 *   the projected package identity
 */
function projectPackageIdentity(entry) {
  return {
    package: entry.package,
    version: entry.version,
    integrity: entry.integrity,
    registry: entry.registry,
  };
}

/**
 * Read and schema-validate one JSON document from the repository.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} relativePath repository-relative path
 * @param {string} schemaId the schema to validate against
 * @returns {Promise<{document: any, bytes: Buffer, digest: string}>} the
 *   parsed, validated document plus its raw bytes and digest
 */
async function readValidatedJson(repositoryDirectory, relativePath, schemaId) {
  const absolutePath = path.join(repositoryDirectory, relativePath);
  const { bytes, digest } = await readFileWithDigest(absolutePath);
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new RepositoryIntakeError(`${relativePath} is not valid JSON`, [
      sourceFinding(
        'REPOSITORY_FILE_NOT_JSON',
        `${relativePath}: ${/** @type {Error} */ (error).message}`,
      ),
    ]);
  }
  assertValidDocument(schemaId, parsed, relativePath);
  return { document: parsed, bytes, digest };
}

/**
 * Resolve one interactions origin from an environment value.
 *
 * Accepts an `https:` origin, or an `http:` origin only for `localhost` or
 * `127.0.0.1` (the local stack). The value must be a bare origin: no
 * credentials, path, query or fragment.
 *
 * @param {string} name the environment variable name (for messages)
 * @param {string | undefined} value the raw environment value
 * @param {string} fallback the production default
 * @returns {string} the normalized origin
 */
export function resolveInteractionsOrigin(name, value, fallback) {
  if (value === undefined || value === '') {
    return fallback;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  const isLocalHttp =
    url !== null &&
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  const bare =
    url !== null &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '' &&
    !value.endsWith('?') &&
    !value.endsWith('#');
  if (url === null || !bare || (url.protocol !== 'https:' && !isLocalHttp)) {
    throw new RepositoryIntakeError(
      `${name} must be an https origin (or an http localhost/127.0.0.1 origin) with no path, query or fragment`,
      [sourceFinding('INTERACTIONS_ORIGIN_INVALID', name)],
    );
  }
  return url.origin;
}

/**
 * Read `<modules directory>/interactions.json` when it exists.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} modulesDirectory `repository.json`'s `modules` path
 * @param {NodeJS.ProcessEnv} env the process environment
 * @returns {Promise<{config: unknown, apiOrigin: string, appOrigin: string} | null>}
 *   the module selection, or `null` when the file is absent
 */
async function readInteractionsModule(
  repositoryDirectory,
  modulesDirectory,
  env,
) {
  const relativePath = path.posix.join(
    modulesDirectory.replace(/\\/gu, '/'),
    'interactions.json',
  );
  try {
    await stat(path.join(repositoryDirectory, relativePath));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  const doc = await readValidatedJson(
    repositoryDirectory,
    relativePath,
    SCHEMA.interactionsConfig,
  );
  // JSON Schema cannot express "unique by property"; spec section 3 requires
  // unique reaction keys and unique orders.
  for (const field of ['key', 'order']) {
    const seen = new Set();
    for (const definition of doc.document.reactions.definitions) {
      if (seen.has(definition[field])) {
        throw new RepositoryIntakeError(
          `${relativePath}: reactions.definitions[].${field} must be unique (duplicate ${JSON.stringify(definition[field])})`,
          [
            sourceFinding(
              'INTERACTIONS_REACTION_DUPLICATE',
              `${relativePath}: duplicate ${field}`,
              { path: relativePath, field },
            ),
          ],
        );
      }
      seen.add(definition[field]);
    }
  }
  return {
    config: doc.document,
    apiOrigin: resolveInteractionsOrigin(
      'GALA_API_ORIGIN',
      env.GALA_API_ORIGIN,
      DEFAULT_INTERACTIONS_API_ORIGIN,
    ),
    appOrigin: resolveInteractionsOrigin(
      'GALA_APP_ORIGIN',
      env.GALA_APP_ORIGIN,
      DEFAULT_INTERACTIONS_APP_ORIGIN,
    ),
  };
}

/**
 * Read `<modules directory>/analytics.json` when it exists. The schema is
 * closed, so schema validation is the only check.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} modulesDirectory `repository.json`'s `modules` path
 * @returns {Promise<{config: unknown} | null>} the module selection, or `null`
 *   when the file is absent
 */
async function readAnalyticsModule(repositoryDirectory, modulesDirectory) {
  return readConfigModule(
    repositoryDirectory,
    modulesDirectory,
    'analytics.json',
    SCHEMA.analyticsConfig,
  );
}

/**
 * Read `<modules directory>/ads.json` when it exists. The schema is closed,
 * so schema validation is the only check.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} modulesDirectory `repository.json`'s `modules` path
 * @returns {Promise<{config: unknown} | null>} the module selection, or `null`
 *   when the file is absent
 */
async function readAdsModule(repositoryDirectory, modulesDirectory) {
  return readConfigModule(
    repositoryDirectory,
    modulesDirectory,
    'ads.json',
    SCHEMA.adsConfig,
  );
}

/**
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} modulesDirectory `repository.json`'s `modules` path
 * @param {string} fileName the module file name
 * @param {string} schemaId the schema the file must satisfy
 * @returns {Promise<{config: unknown} | null>} the module selection, or `null`
 *   when the file is absent
 */
async function readConfigModule(
  repositoryDirectory,
  modulesDirectory,
  fileName,
  schemaId,
) {
  const relativePath = path.posix.join(
    modulesDirectory.replace(/\\/gu, '/'),
    fileName,
  );
  try {
    await stat(path.join(repositoryDirectory, relativePath));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  const doc = await readValidatedJson(
    repositoryDirectory,
    relativePath,
    schemaId,
  );
  return { config: doc.document };
}

/**
 * Split one `content/*.md` file into its bounded YAML frontmatter block's
 * raw text and the raw Markdown body, per DEC-006's "UTF-8 Markdown with a
 * bounded YAML frontmatter block" (the `---`/`---` fence is the near-
 * universal Markdown-frontmatter delimiter convention; DEC-006 fixes the
 * frontmatter's content model, not this specific fence spelling).
 *
 * @param {string} text the file's UTF-8 text
 * @param {string} relativePath repository-relative path, for error messages
 * @returns {{frontmatterText: string, body: string, rawBody: string}} the
 *   split parts. `body` is what is rendered (leading empty lines removed);
 *   `rawBody` is everything after the closing fence line, unmodified, which
 *   is what an edition's `sourceDigest` is taken over (see
 *   `content-editions.js`).
 */
function splitFrontmatterFence(text, relativePath) {
  const lines = text.split('\n');
  if (lines[0] !== '---') {
    throw new RepositoryIntakeError(
      `${relativePath} must start with a "---" YAML frontmatter fence`,
      [sourceFinding('CONTENT_FRONTMATTER_FENCE_MISSING', relativePath)],
    );
  }
  const closingIndex = lines.indexOf('---', 1);
  if (closingIndex === -1) {
    throw new RepositoryIntakeError(
      `${relativePath}'s "---" YAML frontmatter fence is never closed with "---"`,
      [sourceFinding('CONTENT_FRONTMATTER_FENCE_UNCLOSED', relativePath)],
    );
  }
  const frontmatterText = lines.slice(1, closingIndex).join('\n');
  const rawBody = lines.slice(closingIndex + 1).join('\n');
  return { frontmatterText, body: rawBody.replace(/^\n+/u, ''), rawBody };
}

/**
 * The most bytes a policy page's Markdown file may have: the API's reader cap,
 * which the contract carries as the same limit.
 */
const MAX_POLICY_BODY_BYTES = 131072;

/**
 * @param {string} child an absolute path
 * @param {string} parent an absolute path
 * @returns {boolean} whether `child` is `parent` or inside it
 */
function isWithinDirectory(child, parent) {
  return child === parent || child.startsWith(`${parent}${path.sep}`);
}

/**
 * Check and read one policy page's Markdown file.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} realRepository the repository root after resolving symbolic links
 * @param {string} bodyPath `publication.json` `policies.<page>.body`
 * @returns {Promise<{reason: 'MISSING' | 'UNSUPPORTED_TYPE' | 'TOO_LARGE' | 'EMPTY', explanation: string, evidence?: Record<string, unknown>} | {bytes: Buffer, digest: string, text: string}>}
 *   the file's bytes, digest and decoded text, or why it cannot be used
 */
async function readPolicyBodyFile(
  repositoryDirectory,
  realRepository,
  bodyPath,
) {
  if (!bodyPath.endsWith('.md')) {
    return {
      reason: 'UNSUPPORTED_TYPE',
      explanation: 'is not a Markdown file (its name must end in ".md")',
    };
  }
  const absolute = path.join(repositoryDirectory, ...bodyPath.split('/'));
  /** @type {string} */
  let real;
  try {
    real = await realpath(absolute);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (
      code === 'ENOENT' ||
      code === 'ENOTDIR' ||
      code === 'ELOOP' ||
      code === 'ENAMETOOLONG'
    ) {
      return {
        reason: 'MISSING',
        explanation: 'does not exist in the repository',
      };
    }
    throw error;
  }
  // The schema's path type has no `..` segment, so the only way out of the
  // repository is a symbolic link; its real location decides.
  if (!isWithinDirectory(real, realRepository)) {
    return {
      reason: 'UNSUPPORTED_TYPE',
      explanation: 'is outside the repository',
    };
  }
  // `lstat`, not `stat`: a symbolic link is never followed.
  const stats = await lstat(absolute);
  if (!stats.isFile()) {
    return { reason: 'MISSING', explanation: 'is not a regular file' };
  }
  // Checked before the read, so an oversized file is never held in memory.
  if (stats.size > MAX_POLICY_BODY_BYTES) {
    return {
      reason: 'TOO_LARGE',
      explanation: `is ${stats.size} bytes, more than the ${MAX_POLICY_BODY_BYTES}-byte limit`,
      evidence: { bytes: stats.size, maxBytes: MAX_POLICY_BODY_BYTES },
    };
  }
  const read = await readFileWithDigest(absolute);
  const text = read.bytes.toString('utf8');
  // The GET contract requires a body of at least one character.
  if (text.trim() === '') {
    return {
      reason: 'EMPTY',
      explanation: 'is empty or contains only whitespace',
    };
  }
  return { ...read, text };
}

/**
 * Read and render `publication.json`'s `policies` into `build-input.policies`.
 * Every unusable page is reported together.
 *
 * @param {object} options the inputs
 * @param {string} options.repositoryDirectory absolute repository root
 * @param {string} options.publicationPath repository-relative path of `publication.json`, for messages
 * @param {Record<string, {title: string, body: string}> | undefined} options.policies the authored `policies`, or `undefined` when absent
 * @param {(source: string) => {html: string, bodyDigest: string}} options.normalizeAuthoredMarkdown the template's Markdown normalizer
 * @param {{name: string, version: string, digest: string}} options.renderPolicy the current render policy identity
 * @returns {Promise<Record<string, {title: string, body: Record<string, unknown>}> | null>}
 *   the normalized pages, or `null` when the publication has no `policies`
 */
async function readPolicyPages({
  repositoryDirectory,
  publicationPath,
  policies,
  normalizeAuthoredMarkdown,
  renderPolicy,
}) {
  if (policies === undefined) {
    return null;
  }
  const realRepository = await realpath(repositoryDirectory);
  /** @type {Record<string, {title: string, body: Record<string, unknown>}>} */
  const pages = {};
  /** @type {import('../types.js').PublishActionFinding[]} */
  const findings = [];
  for (const key of /** @type {const} */ (['terms', 'privacy'])) {
    const page = /** @type {{title: string, body: string}} */ (policies[key]);
    const read = await readPolicyBodyFile(
      repositoryDirectory,
      realRepository,
      page.body,
    );
    if ('reason' in read) {
      const recoveries = {
        MISSING: `Add the Markdown file at that path, or point policies.${key}.body at an existing .md file.`,
        UNSUPPORTED_TYPE: `Point policies.${key}.body at a Markdown (.md) file inside the repository.`,
        TOO_LARGE: `Shorten the policy page to at most ${MAX_POLICY_BODY_BYTES} bytes.`,
        EMPTY: `Write the policy text in the Markdown file, or point policies.${key}.body at a file that has some.`,
      };
      findings.push({
        ...sourceFinding(
          `POLICY_BODY_${read.reason}`,
          `${publicationPath}: policies.${key}.body "${page.body}" ${read.explanation}.`,
          { policy: key, path: page.body, ...read.evidence },
        ),
        location: publicationPath,
        recovery: recoveries[read.reason],
      });
      continue;
    }
    const normalized = normalizeAuthoredMarkdown(read.text);
    // A policy body has no media inventory and the template fails closed on an
    // image in one, so refuse it here with a finding the author can act on.
    const images = findImageSources(normalized.html);
    if (images.length > 0) {
      findings.push({
        ...sourceFinding(
          'POLICY_BODY_IMAGE_UNSUPPORTED',
          `${page.body}: a policy page cannot contain images (found ${images.length}).`,
          { policy: key, path: page.body, images: images.length },
        ),
        location: page.body,
        recovery: 'Remove the image from the policy page and retry.',
      });
      continue;
    }
    pages[key] = {
      title: page.title,
      body: {
        sourcePath: page.body,
        sourceDigest: read.digest,
        bodyMediaType: 'text/html',
        body: normalized.html,
        bodyDigest: normalized.bodyDigest,
        renderPolicy: { ...renderPolicy },
      },
    };
  }
  if (findings.length > 0) {
    throw new RepositoryIntakeError(
      `${findings.length} problem(s) with the policy pages named in ${publicationPath}`,
      findings,
    );
  }
  return pages;
}

/**
 * Read the optional `gala/theme-pages/contact.md` into the rendered body that
 * `build-input.publication.contactForm.intro` carries.
 *
 * @param {object} options the inputs
 * @param {string} options.repositoryDirectory absolute repository root
 * @param {(source: string) => {html: string, bodyDigest: string}} options.normalizeAuthoredMarkdown the template's Markdown normalizer
 * @param {{name: string, version: string, digest: string}} options.renderPolicy the current render policy identity
 * @returns {Promise<Record<string, unknown> | null>} the rendered intro, or
 *   `null` when the file is absent or has only whitespace (the template then
 *   shows its default intro)
 */
async function readContactIntro({
  repositoryDirectory,
  normalizeAuthoredMarkdown,
  renderPolicy,
}) {
  try {
    // `lstat`, so a dangling symbolic link still counts as present and is
    // reported below instead of being mistaken for an absent file.
    await lstat(
      path.join(repositoryDirectory, ...THEME_PAGE_CONTACT_PATH.split('/')),
    );
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw error;
  }
  const read = await readPolicyBodyFile(
    repositoryDirectory,
    await realpath(repositoryDirectory),
    THEME_PAGE_CONTACT_PATH,
  );
  if ('reason' in read) {
    if (read.reason === 'EMPTY') {
      return null;
    }
    throw new RepositoryIntakeError(
      `${THEME_PAGE_CONTACT_PATH} ${read.explanation}.`,
      [
        {
          ...sourceFinding(
            `CONTACT_INTRO_${read.reason}`,
            `${THEME_PAGE_CONTACT_PATH} ${read.explanation}.`,
            { path: THEME_PAGE_CONTACT_PATH, ...read.evidence },
          ),
          location: THEME_PAGE_CONTACT_PATH,
          recovery: `Fix ${THEME_PAGE_CONTACT_PATH} (a Markdown file of at most ${MAX_POLICY_BODY_BYTES} bytes inside the repository), or delete it to use the template's default contact introduction.`,
        },
      ],
    );
  }
  const normalized = normalizeAuthoredMarkdown(read.text);
  const images = findImageSources(normalized.html);
  if (images.length > 0) {
    throw new RepositoryIntakeError(
      `${THEME_PAGE_CONTACT_PATH} cannot contain images (found ${images.length})`,
      [
        {
          ...sourceFinding(
            'CONTACT_INTRO_IMAGE_UNSUPPORTED',
            `${THEME_PAGE_CONTACT_PATH}: the contact introduction cannot contain images (found ${images.length}).`,
            { path: THEME_PAGE_CONTACT_PATH, images: images.length },
          ),
          location: THEME_PAGE_CONTACT_PATH,
          recovery: 'Remove the image from the contact introduction and retry.',
        },
      ],
    );
  }
  return {
    sourcePath: THEME_PAGE_CONTACT_PATH,
    sourceDigest: read.digest,
    bodyMediaType: 'text/html',
    body: normalized.html,
    bodyDigest: normalized.bodyDigest,
    renderPolicy: { ...renderPolicy },
  };
}

/**
 * The part of one document's front matter that becomes
 * `build-input.content[].frontmatter`.
 *
 * @param {Record<string, any>} frontmatter the validated front matter
 * @param {ReadonlyMap<string, import('./content-media.js').MediaFile>} mediaFiles
 *   every checked image file, by repository-relative path
 * @param {ReadonlyMap<string, import('./content-media.js').AudioFile>} audioFiles
 *   every checked `listen.audio` file, by repository-relative path
 * @returns {Record<string, unknown>} the normalized front matter
 */
function normalizeContentFrontmatter(frontmatter, mediaFiles, audioFiles) {
  return {
    id: frontmatter.id,
    kind: frontmatter.kind,
    title: frontmatter.title,
    ...(frontmatter.description
      ? { description: frontmatter.description }
      : {}),
    language: frontmatter.language,
    authorIds: frontmatter.authors,
    tags: frontmatter.tags,
    ...(frontmatter.series ? { series: frontmatter.series } : {}),
    ...(frontmatter.seriesOrder
      ? { seriesOrder: frontmatter.seriesOrder }
      : {}),
    status: frontmatter.status === 'draft' ? 'unlisted' : frontmatter.status,
    createdAt: frontmatter.createdAt,
    publishedAt: frontmatter.publishedAt ?? frontmatter.createdAt,
    ...(frontmatter.updatedAt ? { updatedAt: frontmatter.updatedAt } : {}),
    slug: frontmatter.slug,
    ...(frontmatter.route ? { route: frontmatter.route } : {}),
    ...(frontmatter.translationOf
      ? { translationOf: frontmatter.translationOf }
      : {}),
    ...(frontmatter.deleteDate ? { deleteDate: frontmatter.deleteDate } : {}),
    // Summary and FAQ (schemas 3.55.0): articles only, copied as authored (the
    // front-matter schema already bounded their length and members).
    ...(frontmatter.summary ? { summary: frontmatter.summary } : {}),
    ...(frontmatter.faq
      ? {
          faq: frontmatter.faq.map(
            (/** @type {{question: string, answer: string}} */ item) => ({
              question: item.question,
              answer: item.answer,
            }),
          ),
        }
      : {}),
    // After-post action (schemas 3.56.0): articles only, copied as authored
    // (`{kind: 'none'}` hides the site's block on this post).
    ...(frontmatter.action
      ? { action: structuredClone(frontmatter.action) }
      : {}),
    // Share card text and a framed widget (schemas 3.64.0), copied as
    // authored. `announcement` is deliberately not copied: like `newsletter`
    // it is a platform setting, not a build-input member.
    ...(frontmatter.social ? { social: { ...frontmatter.social } } : {}),
    ...(frontmatter.embed ? { embed: { ...frontmatter.embed } } : {}),
    ...(frontmatter.hero
      ? {
          hero: {
            file: {
              path: frontmatter.hero.path,
              sourceDigest: mediaFiles.get(frontmatter.hero.path)?.sourceDigest,
            },
            alt: frontmatter.hero.alt,
            role: frontmatter.hero.role,
          },
        }
      : {}),
    redirects: frontmatter.redirects,
    ...(frontmatter.socialImageRef
      ? { socialImage: resolvedFileOf(mediaFiles, frontmatter.socialImageRef) }
      : {}),
    ...(frontmatter.edition ? { edition: frontmatter.edition } : {}),
    ...(frontmatter.seo ? { seo: { ...frontmatter.seo } } : {}),
    // Listen (schemas 3.26.0): the audio path becomes the checked file's
    // description; the length and format are the author's, copied as written.
    ...(frontmatter.listen
      ? {
          listen: {
            audio: { ...audioFiles.get(frontmatter.listen.audio) },
            durationSeconds: frontmatter.listen.durationSeconds,
            format: frontmatter.listen.format,
          },
        }
      : {}),
  };
}

/**
 * The build-input `resolvedFile` of a checked image.
 *
 * @param {ReadonlyMap<string, {sourceDigest: string}>} mediaFiles every checked image, by path
 * @param {string} imagePath the repository-relative path as authored
 * @returns {{path: string, sourceDigest: string | undefined}} the resolved file
 */
function resolvedFileOf(mediaFiles, imagePath) {
  return {
    path: imagePath,
    sourceDigest: mediaFiles.get(imagePath)?.sourceDigest,
  };
}

// eslint-disable-next-line no-control-regex -- the point is to refuse controls
const PODCAST_CONTROL = /[\u0000-\u001f\u007f]/u;
const PODCAST_EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/u;

/**
 * The template's own rules for the podcast's text members
 * (`internal/podcast.js`), which are narrower than the schema's: a category
 * and a description must not be blank or hold a control character (a line
 * break included), a description is at most 4000 characters, and an owner
 * address is at most 254 characters, with a dotted domain and no quote or
 * angle bracket. The problem never repeats the value.
 *
 * @param {Record<string, any>} podcast the authored `listen.podcast`
 * @returns {string | undefined} what the template would refuse, or `undefined`
 */
function podcastTextProblem(podcast) {
  /** @type {[string, unknown, number][]} */
  const texts = [
    ['category', podcast.category, 100],
    ['description', podcast.description, 4000],
  ];
  for (const [name, value, limit] of texts) {
    if (value === undefined) {
      continue;
    }
    if (
      typeof value !== 'string' ||
      value.trim() === '' ||
      PODCAST_CONTROL.test(value) ||
      [...value].length > limit
    ) {
      return `the podcast ${name} is blank, holds a control character or line break, or is too long`;
    }
  }
  const email = podcast.ownerEmail;
  if (
    email !== undefined &&
    !(
      typeof email === 'string' &&
      email.length <= 254 &&
      PODCAST_EMAIL.test(email)
    )
  ) {
    return 'the podcast owner address is not one address with a dotted domain of at most 254 characters';
  }
  return undefined;
}

/**
 * Decide whether `publication.json`'s `listen.podcast` reaches the build input
 * and register its cover with the media references when it does.
 *
 * The cover is judged first (`judgePodcastCover`). With the feed on (Listen and
 * the podcast both enabled) a cover the template would refuse, or cannot find,
 * drops the whole member and adds a `PODCAST_COVER_UNUSABLE` warning to
 * `warnings`; the publish continues without the feed. With the feed off the
 * member rides along when the file resolves as an image at all (the schema
 * requires the cover's digest) and is dropped silently when it does not; the
 * template builds no feed either way.
 *
 * @param {object} options the inputs
 * @param {Record<string, any> | undefined} options.listen the authored `listen` member
 * @param {string} options.repositoryDirectory absolute repository root
 * @param {readonly {path: string}[] | undefined} options.assetRoots the declared asset roots
 * @param {string} options.document the publication document's path
 * @param {import('./content-media.js').MediaReference[]} options.mediaReferences receives the cover reference
 * @param {import('../types.js').PublishActionFinding[]} options.warnings receives the non-blocking finding
 * @returns {Promise<{rest: Record<string, unknown>, cover: string} | undefined>}
 *   the podcast without its cover and the cover path, or `undefined` when it is left out
 */
async function settlePodcast({
  listen,
  repositoryDirectory,
  assetRoots,
  document,
  mediaReferences,
  warnings,
}) {
  const podcast = listen?.podcast;
  if (podcast === undefined) {
    return undefined;
  }
  const { cover, ...rest } = podcast;
  const feedOn = listen?.enabled === true && podcast.enabled === true;
  // The template checks the whole member whether or not the feed is on, and
  // refuses what the schema allows (a blank category, a line break or a blank
  // in the description, an address without a dotted domain).
  const textProblem = podcastTextProblem(podcast);
  const verdict = textProblem
    ? /** @type {{resolved: false, why: string}} */ ({
        resolved: false,
        why: textProblem,
      })
    : await judgePodcastCover({
        repositoryDirectory,
        assetRoots,
        source: cover,
        document,
      });
  if (verdict.resolved && (verdict.usable || !feedOn)) {
    mediaReferences.push({
      document,
      origin: 'podcastCover',
      source: cover,
      alt: '',
    });
    return { rest, cover };
  }
  if (feedOn) {
    const setting = textProblem !== undefined;
    warnings.push({
      code: setting ? 'PODCAST_SETTING_UNUSABLE' : 'PODCAST_COVER_UNUSABLE',
      severity: 'WARNING',
      detail: `The podcast feed was left out of this publish: ${verdict.why ?? 'the cover cannot be used'}. The site itself is published.`,
      location: document,
      evidence: {
        document,
        pointer: setting ? '/listen/podcast' : '/listen/podcast/cover',
        ...(setting ? {} : { cover }),
      },
      recovery: setting
        ? 'Correct the podcast settings in gala/publication.json, then publish again.'
        : 'Add a square PNG or JPEG cover, 1400 to 3000 pixels a side, at that path under an asset root, then publish again.',
      overridable: false,
    });
  }
  return undefined;
}

/** The author-file extension in which the server records earlier display names. */
const FORMER_NAMES_EXTENSION = 'com.galascribe.former-names';

/** The most former names one author carries (the newest ones are kept). */
const MAX_FORMER_NAMES = 20;

/**
 * The optional `formerNames` member of a normalized author: the earlier
 * display names the server records in the author file under
 * `extensions["com.galascribe.former-names"]` (a list, newest last). A name
 * is kept when the author schema would accept it as `displayName` (NFC plain
 * text of 1 to 120 graphemes, checked by the schema's own validator) and it
 * is one line, not blank, not the current display name and not already
 * listed; order is kept and only the newest {@link MAX_FORMER_NAMES} remain.
 * Anything malformed is dropped silently: a build never fails over this.
 *
 * @param {Record<string, any>} authorDocument a validated author document
 * @returns {{formerNames?: string[]}} the member, or nothing when no name
 *   is kept
 */
function formerNamesMember(authorDocument) {
  const listed = authorDocument.extensions?.[FORMER_NAMES_EXTENSION];
  if (!Array.isArray(listed)) {
    return {};
  }
  /** @type {Set<string>} */
  const seen = new Set([authorDocument.displayName]);
  /** @type {string[]} */
  const kept = [];
  for (const name of listed) {
    if (
      typeof name !== 'string' ||
      seen.has(name) ||
      name.trim() === '' ||
      /[\r\n\u2028\u2029]/u.test(name) ||
      !validateGalaDocument(SCHEMA.author, {
        ...authorDocument,
        displayName: name,
      }).valid
    ) {
      continue;
    }
    seen.add(name);
    kept.push(name);
  }
  return kept.length === 0
    ? {}
    : { formerNames: kept.slice(Math.max(0, kept.length - MAX_FORMER_NAMES)) };
}

/**
 * Build one validated `urn:gala:schema:build-input:2.0.0` document from a
 * repository directory (S2-T20 deliverable (1)).
 *
 * @param {{repositoryDirectory: string, includeDraftsAsUnlisted?: boolean, env?: NodeJS.ProcessEnv, warnings?: import('../types.js').PublishActionFinding[], fetchImpl?: typeof fetch}} options the absolute repository directory, candidate-render policy, the environment that supplies `GALA_API_ORIGIN`/`GALA_APP_ORIGIN`, and an optional array that receives the non-blocking findings (a dropped Prism edition is the only source today); without it they are discarded
 * @returns {Promise<Record<string, unknown>>} the validated build-input
 *   document. `buildInput.packages.theme` (sourced from `lock.json`; the
 *   intake refuses with `THEME_SELECTION_MISMATCH` when `appearance.json`
 *   names a different theme package) is the theme identity provenance building and any other
 *   theme-aware caller should reuse.
 */
export async function buildBuildInputFromRepository({
  repositoryDirectory,
  includeDraftsAsUnlisted = false,
  env = process.env,
  warnings = [],
  fetchImpl = globalThis.fetch,
}) {
  if (!path.isAbsolute(repositoryDirectory)) {
    throw new RepositoryIntakeError(
      'repositoryDirectory must be an absolute path',
      [sourceFinding('REPOSITORY_DIRECTORY_NOT_ABSOLUTE', repositoryDirectory)],
    );
  }

  // DEC-006: "The fixed discovery path is `gala/repository.json`. The
  // committed resolver output is `gala.lock.json`." These are the only two
  // names with format-level special meaning; every other path is read from
  // whatever `repository.json`/`publication.json` themselves declare.
  const repository = await readValidatedJson(
    repositoryDirectory,
    'gala/repository.json',
    SCHEMA.repository,
  );
  const lock = await readValidatedJson(
    repositoryDirectory,
    'gala.lock.json',
    SCHEMA.lock,
  );
  const expectedLockDigest = LOCK_DIGEST_PROFILE.digest(lock.document);
  if (lock.document.lockDigest !== expectedLockDigest) {
    throw new RepositoryIntakeError(
      'gala.lock.json lockDigest does not authenticate the complete lock',
      [
        sourceFinding(
          'LOCK_DIGEST_MISMATCH',
          'gala.lock.json: lockDigest is not the GALA-LOCK-V2 digest of the complete lock',
          {
            claimedLockDigest: lock.document.lockDigest,
            expectedLockDigest,
          },
        ),
      ],
    );
  }
  try {
    requireThemeArtifact(
      /** @type {Record<string, unknown>} */ (lock.document.theme),
      'LOCK_THEME_IDENTITY_INVALID',
    );
  } catch (mismatch) {
    const detail = /** @type {Error} */ (mismatch).message;
    throw new RepositoryIntakeError(detail, [
      sourceFinding('LOCK_THEME_IDENTITY_INVALID', detail, {
        themePackage: lock.document.theme?.package,
      }),
    ]);
  }
  // A theme with a renderer floor (Storybook needs template 4.32.0) is refused
  // before any build when the lock names an older renderer: the theme's own
  // templateRange does not protect, so an older renderer would draw it as an
  // ordinary site.
  try {
    requireTemplateForTheme(
      String(lock.document.theme.package),
      lock.document.template?.version,
      'LOCK_THEME_TEMPLATE_TOO_OLD',
    );
  } catch (tooOld) {
    const detail = /** @type {Error} */ (tooOld).message;
    throw new RepositoryIntakeError(detail, [
      sourceFinding('LOCK_THEME_TEMPLATE_TOO_OLD', detail, {
        themePackage: lock.document.theme.package,
        templateVersion: lock.document.template?.version,
      }),
    ]);
  }
  const publicationDoc = await readValidatedJson(
    repositoryDirectory,
    repository.document.publication,
    SCHEMA.publication,
  );
  const navigationDoc = repository.document.navigation
    ? await readValidatedJson(
        repositoryDirectory,
        repository.document.navigation,
        SCHEMA.navigation,
      )
    : null;
  const appearanceDoc = repository.document.appearance
    ? await readValidatedJson(
        repositoryDirectory,
        repository.document.appearance,
        SCHEMA.appearance,
      )
    : null;
  if (!navigationDoc || !appearanceDoc) {
    throw new RepositoryIntakeError(
      'repository.json must declare both "navigation" and "appearance" (this package does not support the built-in-default source)',
      [
        sourceFinding(
          'REPOSITORY_NAVIGATION_OR_APPEARANCE_MISSING',
          repositoryDirectory,
        ),
      ],
    );
  }

  if (publicationDoc.document.profile || publicationDoc.document.footerCard) {
    throw new RepositoryIntakeError(
      'publication.json profile/footerCard are not supported by this normalization step (documented scope reduction)',
      [
        sourceFinding(
          'PUBLICATION_PROFILE_OR_FOOTER_CARD_UNSUPPORTED',
          'publication.json',
        ),
      ],
    );
  }

  // --- authors -------------------------------------------------------------
  /** @type {Record<string, unknown>[]} */
  const authors = [];
  /** @type {Map<string, {document: string, source: string}>} */
  const authorAvatars = new Map();
  for (const authorRef of publicationDoc.document.authors) {
    const authorDoc = await readValidatedJson(
      repositoryDirectory,
      authorRef,
      SCHEMA.author,
    );
    if (authorDoc.document.avatarRef) {
      // Checked with the other single-file images below.
      authorAvatars.set(authorDoc.document.id, {
        document: authorRef,
        source: authorDoc.document.avatarRef,
      });
    }
    authors.push({
      id: authorDoc.document.id,
      displayName: authorDoc.document.displayName,
      biography: authorDoc.document.biography,
      ...(authorDoc.document.pronouns
        ? { pronouns: authorDoc.document.pronouns }
        : {}),
      links: authorDoc.document.links,
      ...formerNamesMember(authorDoc.document),
      localized: authorDoc.document.localized,
      sourcePath: authorRef,
      sourceDigest: authorDoc.digest,
    });
  }
  const knownAuthorIds = new Set(
    authors.map((author) => /** @type {string} */ (author.id)),
  );

  // --- publication -----------------------------------------------------------
  const publicationAuthorIds = [
    ...new Set(authors.map((author) => /** @type {string} */ (author.id))),
  ];
  if (publicationDoc.document.contactRef) {
    throw new RepositoryIntakeError(
      'publication.json contactRef is not supported (documented scope reduction); remove it, the default image and crawlers are supported',
      [sourceFinding('PUBLICATION_CONTACT_UNSUPPORTED', 'publication.json')],
    );
  }
  // Single-file image references (default image, brand mark, wordmark) are
  // checked together with the content images further down; the resolved
  // `{path, sourceDigest}` is added to the publication and appearance then.
  /** @type {import('./content-media.js').MediaReference[]} */
  const mediaReferences = [];
  // The audio files the articles' `listen.audio` members name, checked apart
  // from the images (own limits, own formats) but in the same pass.
  /** @type {import('./content-media.js').AudioReference[]} */
  const audioReferences = [];
  // The PDFs the `file` blocks of the bodies name (schemas 3.32.0), checked
  // apart from the images (own format, own limits) but in the same pass.
  /** @type {import('./content-media.js').FileReference[]} */
  const fileReferences = [];
  for (const { document, source } of authorAvatars.values()) {
    mediaReferences.push({ document, origin: 'authorAvatar', source, alt: '' });
  }
  if (publicationDoc.document.defaultImageRef) {
    mediaReferences.push({
      document: repository.document.publication,
      origin: 'defaultImage',
      source: publicationDoc.document.defaultImageRef,
      alt: '',
    });
  }
  // Podcast feed (schemas 3.53.0): the cover is judged before it is referenced,
  // so a missing, non-image or wrong-sized cover leaves the podcast out of the
  // build input (the site publishes, the feed is not built) instead of failing
  // the publish or handing the template a cover it would refuse.
  const podcastSetting = await settlePodcast({
    listen: publicationDoc.document.listen,
    repositoryDirectory,
    assetRoots: repository.document.assetRoots,
    document: repository.document.publication,
    mediaReferences,
    warnings,
  });
  const publication = {
    id: publicationDoc.document.id,
    slug: publicationDoc.document.slug,
    title: publicationDoc.document.title,
    description: publicationDoc.document.description,
    canonicalBase: publicationDoc.document.canonicalBase,
    defaultLanguage: publicationDoc.document.defaultLanguage,
    authorIds: publicationAuthorIds,
    socialLinks: publicationDoc.document.socialLinks,
    ...(publicationDoc.document.crawlers
      ? { crawlers: { ...publicationDoc.document.crawlers } }
      : {}),
    // Listing, AI-rights and performance settings (schemas 3.25.x), copied as
    // authored; the publication schema already validated their members.
    ...(publicationDoc.document.listing
      ? { listing: { ...publicationDoc.document.listing } }
      : {}),
    ...(publicationDoc.document.aiRights
      ? { aiRights: { ...publicationDoc.document.aiRights } }
      : {}),
    ...(publicationDoc.document.performance
      ? { performance: { ...publicationDoc.document.performance } }
      : {}),
    // Recommendations (schemas 3.32.0), copied as authored: the schema bounds
    // the list at 24 and the template renders and publishes it.
    ...(publicationDoc.document.recommendations
      ? {
          recommendations: publicationDoc.document.recommendations.map(
            (/** @type {Record<string, unknown>} */ recommendation) => ({
              ...recommendation,
            }),
          ),
        }
      : {}),
    // Audience settings (schemas 3.22.0), copied as authored. The schema
    // already refused any other member, so nothing unknown can ride along.
    // `sharing` is resolved against the platform list after the modules are
    // read (see `resolveSharing`); it is always present in the build input.
    ...(publicationDoc.document.newsletter
      ? { newsletter: { ...publicationDoc.document.newsletter } }
      : {}),
    // Allowed embed origins (schemas 3.64.0), copied as authored.
    ...(publicationDoc.document.embeds
      ? { embeds: structuredClone(publicationDoc.document.embeds) }
      : {}),
    // After-post action (schemas 3.56.0), copied as authored; the schema
    // already refused any other member.
    ...(publicationDoc.document.postAction
      ? { postAction: structuredClone(publicationDoc.document.postAction) }
      : {}),
    // Listen (schemas 3.26.0): always present in the build input. A
    // publication.json without the member is the same as `enabled: false`.
    listen: { enabled: publicationDoc.document.listen?.enabled === true },
    sourcePath: 'publication.json',
    sourceDigest: publicationDoc.digest,
  };
  if (publication.id !== repository.document.publicationId) {
    throw new RepositoryIntakeError(
      'repository.json publicationId does not match publication.json id',
      [sourceFinding('REPOSITORY_PUBLICATION_ID_MISMATCH', 'repository.json')],
    );
  }

  // --- navigation ------------------------------------------------------------
  const navigation = {
    items: navigationDoc.document.items,
    footerItems: navigationDoc.document.footerItems,
    source: {
      kind: 'authored',
      sourcePath: repository.document.navigation,
      sourceDigest: navigationDoc.digest,
    },
  };

  // --- packages (lock.json is the authority for the theme identity; appearance.json must agree) ----
  const packages = {
    schemas: projectPackageIdentity(lock.document.schemas),
    template: projectPackageIdentity(lock.document.template),
    theme: projectPackageIdentity(lock.document.theme),
    publisher: lock.document.publisher.map(projectPackageIdentity),
    dependencies: lock.document.dependencies.map(projectPackageIdentity),
  };

  // --- theme selection consistency ----------------------------------------------
  const appearanceThemePackage = themePackageNameOf(
    String(appearanceDoc.document.theme),
  );
  if (appearanceThemePackage !== packages.theme.package) {
    throw new RepositoryIntakeError(
      `appearance.json selects ${appearanceThemePackage} but gala.lock.json pins ${packages.theme.package}`,
      [
        {
          ...sourceFinding(
            'THEME_SELECTION_MISMATCH',
            `gala/appearance.json chooses ${appearanceThemePackage} but gala.lock.json pins ${packages.theme.package}. The two files must name the same theme.`,
            {
              appearanceTheme: appearanceThemePackage,
              lockTheme: packages.theme.package,
            },
          ),
          recovery:
            'Choose the theme again in Galascribe \u2192 Settings \u2192 Appearance, which updates both files.',
        },
      ],
    );
  }

  // --- appearance --------------------------------------------------------------
  for (const origin of /** @type {const} */ (['brandMark', 'wordmark'])) {
    if (appearanceDoc.document[origin]) {
      mediaReferences.push({
        document: repository.document.appearance,
        origin,
        source: appearanceDoc.document[origin],
        alt: '',
      });
    }
  }
  if (
    appearanceDoc.document.fontAssetRefs &&
    appearanceDoc.document.fontAssetRefs.length > 0
  ) {
    throw new RepositoryIntakeError(
      'appearance.json fontAssetRefs are not supported (documented scope reduction; brandMark and wordmark are supported)',
      [
        sourceFinding(
          'APPEARANCE_MEDIA_UNSUPPORTED',
          repository.document.appearance,
        ),
      ],
    );
  }
  const appearance = {
    theme: `${packages.theme.package}@${packages.theme.version}`,
    colorMode: appearanceDoc.document.colorMode,
    headerComposition: appearanceDoc.document.headerComposition,
    footerComposition: appearanceDoc.document.footerComposition,
    typeScale: appearanceDoc.document.typeScale,
    ...(appearanceDoc.document.attribution === undefined
      ? {}
      : { attribution: { ...appearanceDoc.document.attribution } }),
    ...(appearanceDoc.document.mediaColor === undefined
      ? {}
      : { mediaColor: appearanceDoc.document.mediaColor }),
    fontAssets: [],
    tokens: structuredClone(appearanceDoc.document.tokens ?? {}),
    source: {
      kind: 'authored',
      sourcePath: repository.document.appearance,
      sourceDigest: appearanceDoc.digest,
    },
  };

  // --- content -----------------------------------------------------------------
  const contentDirectory = path.join(repositoryDirectory, 'content');
  /** @type {string[]} */
  let contentFileNames;
  try {
    contentFileNames = (await readdir(contentDirectory))
      .filter((name) => name.endsWith('.md'))
      .sort();
  } catch {
    contentFileNames = [];
  }
  if (contentFileNames.length === 0) {
    throw new RepositoryIntakeError(
      'repository must have at least one content/*.md file',
      [sourceFinding('REPOSITORY_CONTENT_EMPTY', 'content/')],
    );
  }

  // The About page is a mandatory content document outside `content/`.
  const aboutStat = await stat(
    path.join(repositoryDirectory, THEME_PAGE_ABOUT_PATH),
  ).catch(() => null);
  if (aboutStat === null || !aboutStat.isFile()) {
    throw new RepositoryIntakeError(
      `the About page ${THEME_PAGE_ABOUT_PATH} is missing`,
      [
        {
          ...sourceFinding('THEME_PAGE_MISSING', THEME_PAGE_ABOUT_PATH),
          location: THEME_PAGE_ABOUT_PATH,
          recovery: `Add the About page as a content document at ${THEME_PAGE_ABOUT_PATH} (front matter with kind: page and slug: about), or restore it by running Galascribe's repository set-up.`,
        },
      ],
    );
  }

  const { normalizeAuthoredMarkdown } =
    /** @type {{normalizeAuthoredMarkdown: (source: string) => {html: string, bodyDigest: string}}} */ (
      await importTemplatePublicEntry()
    );
  const renderPolicy = await currentRenderPolicyIdentity();
  const sourceRevision = await resolveSourceRevision(repositoryDirectory);
  const buildEpoch = await resolveBuildEpoch(repositoryDirectory);

  // Pass 1: read, split, parse and validate every document. An edition sorts
  // before its article by file name (`post.edition.quick-read.md` <
  // `post.md`), so no document can be judged until every document is read.
  /** @type {{relativePath: string, sourceDigest: string, frontmatter: Record<string, any>, markdownBody: string, rawBody: string}[]} */
  const documents = [];
  const documentPaths = [
    ...contentFileNames.map((fileName) => `content/${fileName}`),
    THEME_PAGE_ABOUT_PATH,
  ];
  for (const relativePath of documentPaths) {
    const absolutePath = path.join(repositoryDirectory, relativePath);
    const { bytes, digest: sourceDigest } =
      await readFileWithDigest(absolutePath);
    const {
      frontmatterText,
      body: markdownBody,
      rawBody,
    } = splitFrontmatterFence(bytes.toString('utf8'), relativePath);

    let frontmatter;
    try {
      frontmatter = parseConstrainedYamlFrontmatter(frontmatterText);
    } catch (error) {
      throw new RepositoryIntakeError(
        `${relativePath}'s frontmatter fence failed to parse under DEC-006's constrained YAML subset`,
        [
          sourceFinding(
            'CONTENT_FRONTMATTER_PARSE_FAILED',
            `${relativePath}: ${/** @type {Error} */ (error).message}`,
            {
              reasonCode:
                /** @type {import('./frontmatter.js').FrontmatterParseError} */ (
                  error
                ).reasonCode,
            },
          ),
        ],
      );
    }
    assertValidDocument(SCHEMA.contentFrontmatter, frontmatter, relativePath);
    documents.push({
      relativePath,
      sourceDigest,
      frontmatter,
      markdownBody,
      rawBody,
    });
  }

  // The author-repository contract also admits `draft` and `archived`, but
  // build-input intentionally contains only material that may enter a
  // generated publication. Keep those source files covered by the verified
  // repository digest while omitting them from the render input.
  const inBuild = documents.filter(
    ({ frontmatter }) =>
      frontmatter.status !== 'archived' &&
      (frontmatter.status !== 'draft' || includeDraftsAsUnlisted),
  );
  // Editions whose article is missing from the build, or has changed since the
  // edition was made, are left out with a warning (never a failure).
  const editions = evaluateEditions(inBuild);
  warnings.push(...editions.warnings);
  const built = inBuild.filter(
    ({ relativePath }) => !editions.dropped.has(relativePath),
  );

  // Pass 2: authors, Markdown, and the list of images the documents refer to.
  const prepared = built.map(({ relativePath, frontmatter, markdownBody }) => {
    for (const authorId of /** @type {string[]} */ (frontmatter.authors)) {
      if (!knownAuthorIds.has(authorId)) {
        throw new RepositoryIntakeError(
          `${relativePath} references author ${authorId}, which is not one of publication.json's authors`,
          [sourceFinding('CONTENT_AUTHOR_UNKNOWN', relativePath, { authorId })],
        );
      }
    }
    const normalized = normalizeAuthoredMarkdown(markdownBody);
    for (const image of findImageSources(normalized.html)) {
      mediaReferences.push({
        document: relativePath,
        origin: 'body',
        source: image.src,
        alt: image.alt,
      });
    }
    for (const source of findFileBlockSources(normalized.html)) {
      fileReferences.push({ document: relativePath, source });
    }
    if (frontmatter.hero) {
      mediaReferences.push({
        document: relativePath,
        origin: 'hero',
        source: frontmatter.hero.path,
        alt: frontmatter.hero.alt,
      });
    }
    if (frontmatter.socialImageRef) {
      mediaReferences.push({
        document: relativePath,
        origin: 'socialImage',
        source: frontmatter.socialImageRef,
        alt: '',
      });
    }
    if (frontmatter.listen) {
      audioReferences.push({
        document: relativePath,
        source: frontmatter.listen.audio,
      });
    }
    return normalized;
  });

  // Every referenced image is checked and digested; the bytes stay on disk
  // for the template's media pipeline. A body image becomes an entry of its
  // document's `media[]`, a hero becomes `frontmatter.hero.file`. The audio of
  // `listen` is checked the same way and becomes `frontmatter.listen.audio`.
  // Both are judged before either fails, so one run lists every problem.
  const media = await resolveMediaReferences({
    repositoryDirectory,
    assetRoots: repository.document.assetRoots,
    references: mediaReferences,
  });
  const listenAudio = await resolveListenAudio({
    repositoryDirectory,
    assetRoots: repository.document.assetRoots,
    references: audioReferences,
  });
  const contentFiles = await resolveContentFiles({
    repositoryDirectory,
    assetRoots: repository.document.assetRoots,
    references: fileReferences,
    imageCounts: new Map(
      [...media.documents].map(([document, entries]) => [
        document,
        entries.length,
      ]),
    ),
  });
  const mediaFailures = [
    ...(media.findings.length > 0 ? ['images'] : []),
    ...(listenAudio.findings.length > 0 ? ['audio'] : []),
    ...(contentFiles.findings.length > 0 ? ['files'] : []),
  ];
  if (mediaFailures.length > 0) {
    const findings = [
      ...media.findings,
      ...listenAudio.findings,
      ...contentFiles.findings,
    ];
    throw new RepositoryIntakeError(
      `${findings.length} problem(s) with ${mediaFailures.join(' and ')} referenced from content`,
      findings,
    );
  }

  /** @type {Record<string, unknown>[]} */
  const content = built.map((document, index) => {
    const normalized = /** @type {{html: string, bodyDigest: string}} */ (
      prepared[index]
    );
    // The document's `media[]`: its body images and the PDFs of its `file`
    // blocks, ordered by path.
    const mediaEntries = mergeMediaEntries(
      media.documents.get(document.relativePath) ?? [],
      contentFiles.documents.get(document.relativePath) ?? [],
    );
    return {
      frontmatter: normalizeContentFrontmatter(
        document.frontmatter,
        media.files,
        listenAudio.files,
      ),
      body: normalized.html,
      bodyMediaType: 'text/html',
      bodyDigest: normalized.bodyDigest,
      renderPolicy: { ...renderPolicy },
      sourcePath: document.relativePath,
      sourceRevision,
      sourceDigest: document.sourceDigest,
      resolvedAuthorIds: document.frontmatter.authors,
      ...(mediaEntries.length === 0 ? {} : { media: mediaEntries }),
    };
  });

  // --- modules ---------------------------------------------------------------
  const interactions = await readInteractionsModule(
    repositoryDirectory,
    repository.document.modules,
    env,
  );
  const sharing = await resolveSharing({
    apiOrigin:
      interactions?.apiOrigin ??
      resolveInteractionsOrigin(
        'GALA_API_ORIGIN',
        env.GALA_API_ORIGIN,
        DEFAULT_INTERACTIONS_API_ORIGIN,
      ),
    siteTargets: publicationDoc.document.sharing?.targets,
    warnings,
    fetchImpl,
    sharingFile: env[SHARING_FILE_ENV],
  });
  const analytics = await readAnalyticsModule(
    repositoryDirectory,
    repository.document.modules,
  );

  const ads = await readAdsModule(
    repositoryDirectory,
    repository.document.modules,
  );

  // --- policy pages ------------------------------------------------------------
  const policies = await readPolicyPages({
    repositoryDirectory,
    publicationPath: repository.document.publication,
    policies: publicationDoc.document.policies,
    normalizeAuthoredMarkdown,
    renderPolicy,
  });

  // --- contact form (schemas 3.22.0) -------------------------------------------
  // The intro belongs to the form, so the optional file is read only when the
  // publication has a `contactForm`.
  const contactFormDoc = publicationDoc.document.contactForm;
  const contactIntro = contactFormDoc
    ? await readContactIntro({
        repositoryDirectory,
        normalizeAuthoredMarkdown,
        renderPolicy,
      })
    : null;

  // --- repository / rootDigest -----------------------------------------------
  const repositoryFiles = await listRepositoryFiles(repositoryDirectory);
  const rootEntries = [];
  for (const relativePath of repositoryFiles) {
    const { digest } = await readFileWithDigest(
      path.join(repositoryDirectory, relativePath),
    );
    rootEntries.push({ path: relativePath, sha256: digest });
  }
  const rootHash = createHash('sha256');
  rootHash.update(REPOSITORY_ROOT_DOMAIN, 'utf8');
  rootHash.update(JSON.stringify(rootEntries), 'utf8');
  const rootDigest = `sha256:${rootHash.digest('hex')}`;

  const repositoryIdentity = resolveRepositoryIdentity(repositoryDirectory);

  const buildInputWithoutDigest = {
    schemaId: SCHEMA.buildInput,
    schemaVersion: '2.0.0',
    contractVersion: '2.0.0',
    repository: {
      repositoryId: repositoryIdentity.repositoryId,
      repositoryOwnerId: repositoryIdentity.repositoryOwnerId,
      sourceRevision,
      rootDigest,
    },
    sourceRevision,
    packages,
    publication: {
      ...publication,
      listen: {
        ...publication.listen,
        ...(podcastSetting
          ? {
              podcast: {
                ...podcastSetting.rest,
                cover: resolvedFileOf(media.files, podcastSetting.cover),
              },
            }
          : {}),
      },
      sharing,
      ...(contactFormDoc
        ? {
            contactForm: {
              enabled: contactFormDoc.enabled,
              fields: {
                website: contactFormDoc.fields.website,
                phone: contactFormDoc.fields.phone,
              },
              ...(contactIntro ? { intro: contactIntro } : {}),
            },
          }
        : {}),
      ...(publicationDoc.document.defaultImageRef
        ? {
            defaultImage: resolvedFileOf(
              media.files,
              publicationDoc.document.defaultImageRef,
            ),
          }
        : {}),
    },
    authors: authors.map((author) => {
      const avatar = authorAvatars.get(/** @type {string} */ (author.id));
      return avatar
        ? { ...author, avatar: resolvedFileOf(media.files, avatar.source) }
        : author;
    }),
    content,
    navigation,
    appearance: {
      ...appearance,
      ...(appearanceDoc.document.brandMark
        ? {
            brandMark: resolvedFileOf(
              media.files,
              appearanceDoc.document.brandMark,
            ),
          }
        : {}),
      ...(appearanceDoc.document.wordmark
        ? {
            wordmark: resolvedFileOf(
              media.files,
              appearanceDoc.document.wordmark,
            ),
          }
        : {}),
    },
    modules: {
      ...(interactions ? { interactions } : {}),
      ...(analytics ? { analytics } : {}),
      ...(ads ? { ads } : {}),
    },
    ...(policies ? { policies } : {}),
    buildEpoch,
    baseUrl: publication.canonicalBase,
    basePath: '/',
    // DEC-097 section 5: the adapter identity is the lock's selected adapter
    // and the base URL is the publication's canonical base.
    destinationCapabilities: destinationCapabilitiesFromLock({
      lock: lock.document,
      baseUrl: publication.canonicalBase,
    }),
    placements: [],
  };

  const inputDigestHash = createHash('sha256');
  inputDigestHash.update('GALA-PUBLISH-ACTION-BUILD-INPUT-V2\0', 'utf8');
  inputDigestHash.update(JSON.stringify(buildInputWithoutDigest), 'utf8');
  const buildInput = {
    ...buildInputWithoutDigest,
    inputDigest: `sha256:${inputDigestHash.digest('hex')}`,
  };

  assertValidDocument(
    SCHEMA.buildInput,
    buildInput,
    '<normalized build-input>',
  );
  return buildInput;
}

/**
 * Derive `repositoryId`/`repositoryOwnerId` from the GitHub Actions
 * environment when present, or a documented deterministic local stand-in
 * otherwise (never fabricated as a real GitHub identity — S2-T20
 * deliverable).
 *
 * @param {string} repositoryDirectory the absolute repository directory,
 *   used to derive a stable local stand-in
 * @param {NodeJS.ProcessEnv} env the process environment
 * @returns {{repositoryId: string, repositoryOwnerId: string}} the resolved identity
 */
export function resolveRepositoryIdentity(
  repositoryDirectory,
  env = process.env,
) {
  if (
    env.GITHUB_ACTIONS === 'true' &&
    env.GITHUB_REPOSITORY_ID &&
    env.GITHUB_REPOSITORY_OWNER_ID
  ) {
    return {
      repositoryId: env.GITHUB_REPOSITORY_ID,
      repositoryOwnerId: env.GITHUB_REPOSITORY_OWNER_ID,
    };
  }
  const hash = createHash('sha256')
    .update('GALA-PUBLISH-ACTION-LOCAL-REPOSITORY-IDENTITY-V2\0', 'utf8')
    .update(repositoryDirectory, 'utf8')
    .digest();
  // Positive decimal strings (githubPositiveDecimal), derived from the
  // digest rather than fabricated to look like a real GitHub numeric id: 15
  // decimal digits from two independent hash slices, each padded with a
  // leading `1` so the required non-zero leading digit always holds.
  const idDigits =
    BigInt(`0x${hash.subarray(0, 8).toString('hex')}`) % 10n ** 15n;
  const ownerDigits =
    BigInt(`0x${hash.subarray(8, 16).toString('hex')}`) % 10n ** 15n;
  return {
    repositoryId: idDigits.toString(10).padStart(15, '1'),
    repositoryOwnerId: ownerDigits.toString(10).padStart(15, '1'),
  };
}
