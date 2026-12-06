/**
 * Standalone builds (a site that has left Galascribe): the template switches
 * off every reader feature that needs Galascribe, and this module tells the
 * person which of those their repository still has turned on. Each feature
 * that is on in the normalized build input and off in the standalone site
 * becomes one non-blocking finding; a feature the repository already has off
 * is never mentioned.
 *
 * @module
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The refusal of a standalone build; carries its findings so the result
 * envelope reports them (see `findingsFromError`).
 */
export class StandaloneBuildError extends Error {
  /**
   * @param {string} message the plain-sentence message
   * @param {import('../types.js').PublishActionFinding[]} findings the findings
   */
  constructor(message, findings) {
    super(message);
    this.name = 'StandaloneBuildError';
    this.findings = findings;
  }
}

/** Reader-script file name prefixes a standalone site must not contain. */
const READER_SCRIPT_PREFIXES = Object.freeze([
  'gala-interactions-',
  'gala-counts-',
  'gala-signals-',
  'gala-audience-',
]);

/** How many offending paths a finding lists. */
const EVIDENCE_PATH_LIMIT = 10;

/**
 * @param {string} code the finding code
 * @param {string} feature the stable feature name
 * @param {string} sentence what was switched off, in plain words
 * @param {string} recovery what the person can do about it
 * @returns {import('../types.js').PublishActionFinding} the finding
 */
function featureOff(code, feature, sentence, recovery) {
  return {
    code,
    severity: 'WARNING',
    detail: sentence,
    evidence: { feature },
    recovery,
    overridable: false,
  };
}

/**
 * @param {unknown} value a possible object
 * @returns {Record<string, any>} the object, or an empty one
 */
function objectOf(value) {
  return value !== null && typeof value === 'object'
    ? /** @type {Record<string, any>} */ (value)
    : {};
}

/**
 * Refuse a standalone build when the loaded template cannot build one.
 *
 * @param {boolean} supported whether the template exports
 *   `STANDALONE_RENDER_SUPPORTED === true`
 * @returns {void}
 */
export function assertStandaloneTemplate(supported) {
  if (supported) {
    return;
  }
  throw new StandaloneBuildError(
    'The installed template is too old to build a standalone site.',
    [
      {
        code: 'STANDALONE_TEMPLATE_UNSUPPORTED',
        severity: 'TARGET_CONSTRAINT_ERROR',
        detail:
          'The installed template is too old to build a standalone site, so nothing was built.',
        recovery:
          'Pin a toolchain release that includes standalone support, then build again.',
        overridable: false,
      },
    ],
  );
}

/**
 * Every file under a directory, as paths relative to it with `/` separators.
 *
 * @param {string} directory the directory to walk
 * @param {string} [prefix] the relative prefix of `directory`
 * @returns {Promise<string[]>} the relative file paths
 */
async function listFiles(directory, prefix = '') {
  /** @type {string[]} */
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(
        ...(await listFiles(path.join(directory, entry.name), relative)),
      );
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

/**
 * Refuse a standalone site that still carries a Galascribe reader script or
 * an API origin in a page.
 *
 * @param {string} outputDirectory the rendered output directory
 * @returns {Promise<void>} resolves when the output is clean
 */
export async function assertStandaloneOutputClean(outputDirectory) {
  const files = await listFiles(outputDirectory);
  const offending = files.filter((file) => {
    const parts = file.split('/');
    const name = parts.at(-1) ?? '';
    return (
      parts.length === 2 &&
      parts[0] === 'assets' &&
      READER_SCRIPT_PREFIXES.some((prefix) => name.startsWith(prefix))
    );
  });
  for (const file of files) {
    if (
      file.endsWith('.html') &&
      (await readFile(path.join(outputDirectory, file), 'utf8')).includes(
        'data-api-origin=',
      )
    ) {
      offending.push(file);
    }
  }
  if (offending.length === 0) {
    return;
  }
  throw new StandaloneBuildError(
    'The standalone site still contains Galascribe reader features.',
    [
      {
        code: 'STANDALONE_OUTPUT_NOT_CLEAN',
        severity: 'ARTIFACT_SAFETY_ERROR',
        detail:
          'The site still contains a Galascribe reader script or API address, so it was not published as a standalone site.',
        evidence: {
          count: offending.length,
          paths: offending.slice(0, EVIDENCE_PATH_LIMIT),
        },
        recovery:
          'Pin a toolchain release whose template builds a clean standalone site, then build again.',
        overridable: false,
      },
    ],
  );
}

/**
 * How many published documents carry a `poll` fenced block. Document bodies
 * in the normalized build input are rendered HTML in which the fence's
 * language is gone, so the authored source files are read again.
 *
 * @param {Record<string, any>} buildInput the normalized build input
 * @param {string} repositoryDirectory the repository root
 * @returns {Promise<number>} the number of documents with a poll
 */
export async function countPollDocuments(buildInput, repositoryDirectory) {
  const documents = Array.isArray(buildInput.content) ? buildInput.content : [];
  let count = 0;
  for (const document of documents) {
    const status = objectOf(document.frontmatter).status;
    if (
      typeof document.sourcePath !== 'string' ||
      (status !== 'published' && status !== 'unlisted')
    ) {
      continue;
    }
    const absolute = path.resolve(repositoryDirectory, document.sourcePath);
    if (
      !absolute.startsWith(`${path.resolve(repositoryDirectory)}${path.sep}`)
    ) {
      continue;
    }
    const source = await readFile(absolute, 'utf8').catch(() => '');
    if (/^```poll(?![A-Za-z0-9_-])/mu.test(source)) {
      count += 1;
    }
  }
  return count;
}

/**
 * The findings for the Galascribe-dependent features a standalone build
 * switched off.
 *
 * @param {Record<string, any>} buildInput the normalized build input
 * @param {number} [pollDocuments] documents with a poll (see `countPollDocuments`)
 * @returns {import('../types.js').PublishActionFinding[]} one finding per
 *   feature that is on in the repository and off in the standalone site
 */
export function standaloneFindings(buildInput, pollDocuments = 0) {
  /** @type {import('../types.js').PublishActionFinding[]} */
  const findings = [];
  const interactions = objectOf(
    objectOf(objectOf(buildInput.modules).interactions).config,
  );
  const publication = objectOf(buildInput.publication);
  const attribution = objectOf(objectOf(buildInput.appearance).attribution);

  if (objectOf(interactions.reactions).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_REACTIONS_OFF',
        'reactions',
        'Reactions are turned off: they need Galascribe, and this site now builds without it.',
        'Nothing to do. Set "reactions.enabled" to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  if (objectOf(interactions.comments).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_COMMENTS_OFF',
        'comments',
        'Comments are turned off: they need Galascribe, and this site now builds without it.',
        'Nothing to do. Set "comments.enabled" to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  const counts = objectOf(interactions.publicCounts);
  if (counts.reactions === true || counts.comments === true) {
    findings.push(
      featureOff(
        'STANDALONE_PUBLIC_COUNTS_OFF',
        'publicCounts',
        'Public reaction and comment counts are turned off: they need Galascribe, and this site now builds without it.',
        'Nothing to do. Set both "publicCounts" members to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  if (objectOf(interactions.follows).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_FOLLOWS_OFF',
        'follows',
        'Following an author is turned off: it needs Galascribe, and this site now builds without it.',
        'Nothing to do. Set "follows.enabled" to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  if (objectOf(publication.newsletter).mode === 'galascribe') {
    findings.push(
      featureOff(
        'STANDALONE_NEWSLETTER_OFF',
        'newsletter',
        'The newsletter signup is turned off: it needs Galascribe, and this site now builds without it.',
        'Point "newsletter" in publication.json at a signup page of your own to bring a signup back.',
      ),
    );
  }
  if (objectOf(publication.contactForm).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_CONTACT_FORM_OFF',
        'contactForm',
        'The contact form is turned off: it needs Galascribe, and this site now builds without it.',
        'Nothing to do. Set "contactForm.enabled" to false in publication.json to stop seeing this note.',
      ),
    );
  }
  if (attribution.showMadeWith !== false) {
    findings.push(
      featureOff(
        'STANDALONE_MADE_WITH_LINK_OFF',
        'madeWithGalascribe',
        'The "Made with Galascribe" link in the footer is removed: this site now builds without Galascribe.',
        'Nothing to do. Set "showMadeWith" to false under "attribution" in appearance.json to stop seeing this note.',
      ),
    );
  }
  if (pollDocuments > 0) {
    findings.push({
      ...featureOff(
        'STANDALONE_POLL_VOTING_OFF',
        'polls',
        'Polls show their question and options as a plain list; readers cannot vote, because voting needs Galascribe.',
        'Replace the poll with a link to a poll on a service of your own, or leave it as a list.',
      ),
      evidence: { feature: 'polls', count: pollDocuments },
    });
  }
  return findings;
}
