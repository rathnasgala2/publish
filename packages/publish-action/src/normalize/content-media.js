/**
 * Content media references: which repository files an article, page or
 * edition refers to as an image, and whether each one is a file the renderer
 * may read.
 *
 * Two kinds of reference exist. A body image is `![alt](path)` in the
 * Markdown body; a hero is the `hero.path` of the front matter. Intake checks
 * every file either kind names, digests it, and hands the renderer:
 *
 * - for a body image, one entry in that document's `content[].media[]`
 *   (`{path, sourceDigest, mediaType, byteLength}`, ordered by path), which is
 *   the inventory the renderer resolves the body's `<img src>` against;
 * - for a hero, `frontmatter.hero.file` (`{path, sourceDigest}`).
 *
 * The bytes stay on disk: the sandbox mounts the repository read-only and the
 * template's media pipeline reads each file from there, failing closed when
 * the bytes do not hash to the digest given here.
 *
 * **Where the body references come from.** From the *sanitized HTML* that
 * `template`'s `normalizeAuthoredMarkdown` produced for the body, not from the
 * Markdown text. That is the exact string the renderer will see, so both sides
 * agree on the set of references and on every `src`: reference-style images,
 * titles, escapes and code spans are all settled by the one Markdown parser,
 * and an `<img>` inside a code block is text, never a reference. The
 * sanitizer removes the `src` of an image whose address has a scheme, so an
 * external image reaches this module as an image with no path.
 *
 * **How a `src` becomes a path** is the renderer's own rule
 * (`template/src/core/internal/media/content-images.js`,
 * `repositoryPathOfImageSource`), applied here so the inventory and the
 * lookup cannot disagree: entities decoded; a scheme, a protocol-relative
 * `//`, a query, a fragment or a backslash never resolves; one leading `/` or
 * `./` is dropped (paths are relative to the repository root, never to the
 * document's directory); the rest is percent-decoded and NFC-normalized; an
 * empty, `.` or `..` segment never resolves. The result is the path the
 * inventory carries and the file is looked for at. A hero's `path` is used
 * exactly as written, so it must already be in that final form.
 *
 * **Where the file may be.** Under an `assetRoots` entry of
 * `gala/repository.json`, as a regular file whose real location (after any
 * directory symbolic link) is still inside that root and inside the
 * repository. A symbolic link is never followed. Its first bytes must be a
 * PNG, JPEG, WebP, AVIF or GIF image; SVG is refused. The `mediaType` the
 * inventory states is taken from those bytes, never from the file name.
 *
 * **Limits** mirror `template`'s media pipeline
 * (`src/core/internal/media/limits.js`): one source image at most 10 MiB, at
 * most 2048 distinct images, at most 256 MiB of source bytes together; and the
 * build input's own bounds: 200 images per document, and 5 MiB for an image
 * listed in a document's `media[]` (a hero, which is not listed there, may be
 * up to the template's 10 MiB). The template re-checks its stricter decode
 * ceilings (dimensions, pixels) when it reads the file. Tests keep these
 * numbers equal to the template's and to the installed schema's.
 *
 * **Listen audio** (schemas 3.26.0). An article's front matter `listen.audio`
 * names one MP3 or M4A file, and {@link resolveListenAudio} checks it the way
 * an image is checked: a path from the repository root (used exactly as
 * written), under an `assetRoots` entry, a regular file whose real location is
 * still inside that root, never a symbolic link. The bytes decide the format:
 * `ID3` at offset 0 or an MPEG audio frame sync (`0xFFE`, the eleven set bits
 * that open every frame header) in the first two bytes is MP3
 * (`audio/mpeg`), and an `ftyp` box at offset 4 is M4A (`audio/mp4`). The file
 * name has to agree with the bytes (`.mp3` for MP3, `.m4a` for M4A). Audio has
 * ceilings of its own, counted apart from the images: 25 MiB for one file and
 * 512 MiB for the whole publication ({@link LISTEN_AUDIO_LIMITS}). A failure
 * uses the image findings' codes, `MEDIA_REFERENCE_UNRESOLVED` and
 * `MEDIA_LIMIT_EXCEEDED`, and names the front matter member in
 * `evidence.pointer` (`/listen/audio`). A file that two posts name is
 * inspected and digested once.
 *
 * **File blocks** (schemas 3.32.0, template 4.14.0). A `file` block of a
 * document body (a fenced block whose info string is `file`, key `path`) is
 * found in the sanitized HTML like a body image ({@link findFileBlockSources})
 * and its path follows the body-image rule. {@link resolveContentFiles} checks
 * the PDF the way an image is checked (under an `assetRoots` entry, a regular
 * file, never a symbolic link), requires the name to end in `.pdf` and the
 * bytes to open with `%PDF-`, and lists it in the document's `media[]` as
 * `{path, sourceDigest, mediaType: 'application/pdf', byteLength}`, which is
 * the inventory the template's `media/content-files.js` resolves the block
 * against. A PDF may be at most 10 MiB ({@link CONTENT_FILE_LIMITS}, the
 * template's `MAX_CONTENT_FILE_BYTES` and the schema's bound), and a
 * document's `media[]` at most 200 entries counting images and PDFs together.
 * A failure uses `MEDIA_REFERENCE_UNRESOLVED` and `MEDIA_LIMIT_EXCEEDED` with
 * `evidence.origin` `file`.
 *
 * @module
 */

import { createHash } from 'node:crypto';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

/**
 * @typedef {object} MediaLimits
 * @property {number} maxSourceBytes largest admitted source image, in bytes
 * @property {number} maxDistinctImages most distinct image files one publication may reference
 * @property {number} maxTotalBytes most source bytes all referenced images may add up to
 * @property {number} maxImagesPerDocument most distinct body images one document's `media[]` may list
 * @property {number} maxBodyImageBytes largest image a document's `media[]` may list, in bytes
 */

/**
 * Media ceilings. The first three equal `template`'s `limits.js`
 * (`MAX_IMAGE_SOURCE_BYTES`, `MAX_IMAGES_PER_PUBLICATION`,
 * `MAX_TOTAL_MEDIA_BYTES_PER_PUBLICATION`). The last two are the build
 * input's own: the maximum length of `content[].media[]`, and the largest
 * `byteLength` an image entry of `media[]` may state (5 MiB), so a body image
 * is held to the smaller of that and the template's 10 MiB. A hero is not
 * listed in `media[]`, so it may be as large as the template allows.
 * `test/content-media.test.js` keeps this one equal to the installed schema.
 *
 * @type {Readonly<MediaLimits>}
 */
export const MEDIA_LIMITS = Object.freeze({
  maxSourceBytes: 10_485_760,
  maxDistinctImages: 2048,
  maxTotalBytes: 268_435_456,
  maxImagesPerDocument: 200,
  maxBodyImageBytes: 5_242_880,
});

/**
 * @typedef {object} AudioLimits
 * @property {number} maxFileBytes largest admitted audio file, in bytes
 * @property {number} maxTotalBytes most bytes all the audio files one publication refers to may add up to
 */

/**
 * Audio ceilings: one file at most 25 MiB and one publication at most 512 MiB
 * of audio. They are counted apart from the images, so audio never uses up the
 * image budget or the other way round.
 *
 * @type {Readonly<AudioLimits>}
 */
export const LISTEN_AUDIO_LIMITS = Object.freeze({
  maxFileBytes: 26_214_400,
  maxTotalBytes: 536_870_912,
});

/** The JSON pointer, into an article's front matter, of its audio reference. */
export const LISTEN_AUDIO_POINTER = '/listen/audio';

/**
 * The audio file name endings, each with the media type its bytes must show.
 *
 * @type {readonly (readonly [string, AudioFile['mediaType']])[]}
 */
const AUDIO_ENDINGS = Object.freeze([
  ['.mp3', 'audio/mpeg'],
  ['.m4a', 'audio/mp4'],
]);

/** Most findings one intake failure reports; the rest are counted, not listed. */
export const MAX_MEDIA_FINDINGS = 50;

/** The schema's bound on a repository-relative path, in UTF-8 bytes. */
const MAX_PATH_BYTES = 512;

/** How many leading bytes are read to recognize an image format. */
const SNIFF_BYTES = 4096;

const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:/u;
// eslint-disable-next-line no-control-regex -- the point is to refuse controls
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/u;

/**
 * @typedef {'body' | 'hero' | 'defaultImage' | 'brandMark' | 'wordmark' | 'socialImage' | 'podcastCover' | 'authorAvatar'} MediaOrigin
 */

/**
 * @typedef {object} MediaReference
 * @property {string} document repository-relative path of the document that refers to the image
 * @property {MediaOrigin} origin what refers to the image: a body image, the front matter hero, or one of the single-file references (`defaultImage` of publication.json, `brandMark`/`wordmark` of appearance.json, `socialImage` of the front matter, `podcastCover` of publication.json's `listen.podcast.cover`, `authorAvatar` of an author file's `avatarRef`)
 * @property {string | null} source the reference as written (an `<img src>` with entities decoded, or a hero path); `null` when the image has no usable address
 * @property {string} alt the image's alternative text, for messages
 */

/**
 * One image file as the build input lists it.
 *
 * @typedef {object} MediaFile
 * @property {string} path repository-relative path
 * @property {string} sourceDigest `sha256:` plus 64 lowercase hexadecimal characters
 * @property {'image/png' | 'image/jpeg' | 'image/webp' | 'image/avif' | 'image/gif'} mediaType the format, from the file's bytes
 * @property {number} byteLength the file's size in bytes
 */

/**
 * What an article's front matter `listen.audio` names.
 *
 * @typedef {object} AudioReference
 * @property {string} document repository-relative path of the article whose front matter names the file
 * @property {string} source `listen.audio` as written
 */

/**
 * One audio file as the build input lists it (`listen.audio`).
 *
 * @typedef {object} AudioFile
 * @property {string} sourcePath repository-relative path
 * @property {'audio/mpeg' | 'audio/mp4'} mediaType the format, from the file's bytes
 * @property {number} bytes the file's size in bytes
 * @property {string} sha256 `sha256:` plus 64 lowercase hexadecimal characters
 */

/**
 * @typedef {import('../types.js').PublishActionFinding} Finding
 */

/**
 * @typedef {{reason: string, explanation: string}} Problem
 */

/**
 * Decode the entities `sanitize-html` writes inside an attribute value, in
 * one left-to-right pass (so `&amp;lt;` stays `&lt;`).
 *
 * @param {string} value an attribute value as serialized
 * @returns {string} the decoded value
 */
function decodeAttribute(value) {
  return value.replace(
    /&(amp|lt|gt|quot|#39);/gu,
    (match, name) =>
      /** @type {Record<string, string>} */ ({
        amp: '&',
        lt: '<',
        gt: '>',
        quot: '"',
        '#39': "'",
      })[name] ?? match,
  );
}

/**
 * List the images of a sanitized HTML body in document order.
 *
 * The input must be `normalizeAuthoredMarkdown` output. Its serializer writes
 * every attribute as `name="value"` with `&`, `<`, `>` and `"` escaped, so a
 * tag never contains a raw `>` and the scan below is exact for that output.
 *
 * @param {string} html the sanitized HTML body
 * @returns {{src: string | null, alt: string}[]} one entry per `<img>`; `src`
 *   is `null` when the sanitizer removed or never had one
 */
export function findImageSources(html) {
  /** @type {{src: string | null, alt: string}[]} */
  const images = [];
  for (const match of html.matchAll(/<img\b[^>]*>/giu)) {
    const tag = match[0];
    const src = /\ssrc="([^"]*)"/u.exec(tag);
    const alt = /\salt="([^"]*)"/u.exec(tag);
    const decodedSrc = src?.[1] === undefined ? null : decodeAttribute(src[1]);
    images.push({
      src: decodedSrc === '' ? null : decodedSrc,
      alt: alt?.[1] === undefined ? '' : decodeAttribute(alt[1]),
    });
  }
  return images;
}

/**
 * Normalize the `assetRoots` of `gala/repository.json` for comparison: no
 * leading or trailing slash, no empty entry, no duplicate.
 *
 * @param {readonly {path: string}[] | undefined} assetRoots the declared roots
 * @returns {string[]} the normalized root directories
 */
export function normalizeAssetRoots(assetRoots) {
  const roots = new Set();
  for (const entry of assetRoots ?? []) {
    const root = entry.path.replace(/^\/+/u, '').replace(/\/+$/u, '');
    if (root !== '') {
      roots.add(root);
    }
  }
  return [...roots];
}

/**
 * Turn an `<img src>` (entities already decoded) into the repository path it
 * names, by the renderer's rule (see the module documentation).
 *
 * @param {string} source the `src` value
 * @returns {{path: string} | Problem} the path, or why there is none
 */
export function resolveImageSource(source) {
  if (source.startsWith('//') || SCHEME_PREFIX.test(source)) {
    return {
      reason: 'EXTERNAL_ADDRESS',
      explanation:
        'is an external address; an image must be a file in this repository',
    };
  }
  if (/[?#\\]/u.test(source)) {
    return {
      reason: 'NOT_A_REPOSITORY_PATH',
      explanation: 'contains a query, a fragment or a backslash',
    };
  }
  const relative = source.startsWith('/')
    ? source.slice(1)
    : source.startsWith('./')
      ? source.slice(2)
      : source;
  let decoded;
  try {
    decoded = decodeURIComponent(relative).normalize('NFC');
  } catch {
    return {
      reason: 'NOT_A_REPOSITORY_PATH',
      explanation: 'contains an invalid "%" escape',
    };
  }
  if (
    decoded.includes('\\') ||
    decoded.includes('\u0000') ||
    decoded.split('/').some((segment) => ['', '.', '..'].includes(segment))
  ) {
    return {
      reason: 'NOT_A_REPOSITORY_PATH',
      explanation:
        'has an empty, "." or ".." segment; write the path from the repository root',
    };
  }
  if (Buffer.byteLength(decoded, 'utf8') > MAX_PATH_BYTES) {
    return {
      reason: 'NOT_A_REPOSITORY_PATH',
      explanation: `is longer than ${MAX_PATH_BYTES} bytes`,
    };
  }
  return { path: decoded };
}

/**
 * Why a path that is used exactly as written cannot be used, or `null` when
 * it can. The schema's `repoRelativePath` (NFC, at most 512 UTF-8 bytes, no
 * leading slash, no backslash, no NUL, no dot segment) plus what makes the
 * string safe to hand on verbatim: no scheme, no query or fragment, no `%`
 * escape, no control character, no empty segment.
 *
 * @param {string} value the path as written in the front matter
 * @param {{subject: string, label: string, example: string}} wording what the
 *   path has to name ("an image"), what to call it ("a hero path") and a
 *   well-formed example path, for the messages
 * @returns {Problem | null} the problem, or `null` when it is well formed
 */
function repositoryPathProblem(value, wording) {
  if (SCHEME_PREFIX.test(value) || value.startsWith('//')) {
    return {
      reason: 'EXTERNAL_ADDRESS',
      explanation: `is an external address; ${wording.subject} must be a file in this repository`,
    };
  }
  /** @type {string | null} */
  let explanation = null;
  if (value.startsWith('/')) {
    explanation = `starts with "/"; write the path from the repository root, for example ${wording.example}`;
  } else if (/[?#]/u.test(value)) {
    explanation = 'contains a query or fragment ("?" or "#")';
  } else if (value.includes('%')) {
    explanation = `contains "%"; ${wording.label} is used exactly as written, so rename the file to a name without it`;
  } else if (value.includes('\\') || CONTROL_CHARACTER.test(value)) {
    explanation = 'contains a backslash or a control character';
  } else if (
    value
      .split('/')
      .some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    explanation =
      'has an empty, "." or ".." segment; write the path from the repository root';
  } else if (value.normalize('NFC') !== value) {
    explanation = 'is not Unicode NFC normalized';
  } else if (Buffer.byteLength(value, 'utf8') > MAX_PATH_BYTES) {
    explanation = `is longer than ${MAX_PATH_BYTES} bytes`;
  }
  return explanation === null
    ? null
    : { reason: 'NOT_A_REPOSITORY_PATH', explanation };
}

/**
 * Why a hero path cannot be used as written, or `null` when it can. The
 * schema's `repoRelativePath` (NFC, at most 512 UTF-8 bytes, no leading
 * slash, no backslash, no NUL, no dot segment) plus what makes the string
 * safe to hand on verbatim: no scheme, no query or fragment, no `%` escape, no
 * control character, no empty segment.
 *
 * @param {string} value the front matter `hero.path`
 * @returns {Problem | null} the problem, or `null` when it is well formed
 */
export function heroPathProblem(value) {
  return repositoryPathProblem(value, {
    subject: 'an image',
    label: 'a hero path',
    example: 'assets/hero.jpg',
  });
}

/**
 * Why a front matter `listen.audio` path cannot be used as written, or `null`
 * when it can. The rules are the hero path's (`heroPathProblem`), worded for an
 * audio file.
 *
 * @param {string} value the front matter `listen.audio`
 * @returns {Problem | null} the problem, or `null` when it is well formed
 */
export function audioPathProblem(value) {
  return repositoryPathProblem(value, {
    subject: 'an audio file',
    label: 'an audio path',
    example: 'assets/listen/episode.mp3',
  });
}

/**
 * Recognize an image format from a file's first bytes (the same signatures
 * as the renderer: never the file name).
 *
 * @param {Buffer} head the first bytes of the file
 * @returns {MediaFile['mediaType'] | 'svg' | null} the media type, `'svg'`
 *   for markup that looks like SVG/XML, or `null` for anything else
 */
export function sniffImageMediaType(head) {
  const text = head.subarray(0, SNIFF_BYTES).toString('utf8').trimStart();
  if (
    text.startsWith('﻿') ||
    text.startsWith('<?xml') ||
    text.startsWith('<!--') ||
    text.startsWith('<svg') ||
    /<svg[\s>]/iu.test(text.slice(0, 512))
  ) {
    return 'svg';
  }
  if (
    head.length >= 8 &&
    head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return 'image/png';
  }
  if (
    head.length >= 3 &&
    head[0] === 0xff &&
    head[1] === 0xd8 &&
    head[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    head.length >= 12 &&
    head.subarray(0, 4).toString('latin1') === 'RIFF' &&
    head.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    head.length >= 12 &&
    head.subarray(4, 8).toString('latin1') === 'ftyp' &&
    head.subarray(8, 12).toString('latin1') === 'avif'
  ) {
    return 'image/avif';
  }
  const signature = head.subarray(0, 6).toString('latin1');
  if (signature === 'GIF87a' || signature === 'GIF89a') {
    return 'image/gif';
  }
  return null;
}

/**
 * Recognize an MP3 or M4A file from its first bytes (never from the file
 * name). MP3 is either an ID3v2 tag (`ID3` at offset 0) or, for a file with no
 * tag, an MPEG audio frame sync in the first two bytes: `0xFF` and then three
 * set bits (`0xFFE` is the sync word as the top eleven bits of the four-byte
 * frame header, so MPEG-1, MPEG-2 and MPEG-2.5 frames all qualify). M4A is an
 * ISO base media file, which opens with an `ftyp` box at offset 4.
 *
 * @param {Buffer} head the first bytes of the file
 * @returns {AudioFile['mediaType'] | null} the media type, or `null` for
 *   anything else
 */
export function sniffAudioMediaType(head) {
  if (head.length >= 3 && head.subarray(0, 3).toString('latin1') === 'ID3') {
    return 'audio/mpeg';
  }
  // The second byte is absent from a one-byte head, and then it is no sync.
  if (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0) {
    return 'audio/mpeg';
  }
  if (head.length >= 8 && head.subarray(4, 8).toString('latin1') === 'ftyp') {
    return 'audio/mp4';
  }
  return null;
}

/**
 * The audio format a file name promises: `.mp3` is MP3 and `.m4a` is M4A, in
 * lower case exactly as the schemas' `listen.audio` pattern writes them.
 *
 * @param {string} relativePath a repository-relative path
 * @returns {AudioFile['mediaType'] | null} the media type, or `null` when the
 *   name ends in neither
 */
function audioMediaTypeOfName(relativePath) {
  return (
    AUDIO_ENDINGS.find(([ending]) => relativePath.endsWith(ending))?.[1] ?? null
  );
}

/**
 * @param {string} relativePath a well-formed repository-relative path
 * @param {readonly string[]} roots normalized asset roots
 * @returns {string[]} the roots the path sits under, lexically
 */
function rootsContaining(relativePath, roots) {
  return roots.filter((root) => relativePath.startsWith(`${root}/`));
}

/**
 * @param {string} child an absolute real path
 * @param {string} parent an absolute real path
 * @returns {boolean} whether `child` is `parent` or inside it
 */
function isWithin(child, parent) {
  return child === parent || child.startsWith(`${parent}${path.sep}`);
}

/**
 * Build one media finding in the shared finding shape.
 *
 * @param {string} code `MEDIA_REFERENCE_UNRESOLVED` or `MEDIA_LIMIT_EXCEEDED`
 * @param {string} detail human-readable detail naming the document and path
 * @param {string | undefined} document the document, when one is to blame
 * @param {Record<string, unknown>} evidence machine-readable facts
 * @param {string} recovery what the author can do
 * @returns {Finding} the finding
 */
function mediaFinding(code, detail, document, evidence, recovery) {
  return {
    code,
    severity: 'SOURCE_ERROR',
    detail,
    ...(document === undefined ? {} : { location: document }),
    evidence,
    recovery,
    overridable: false,
  };
}

/**
 * @param {readonly string[]} roots normalized asset roots
 * @returns {string} the roots as the author wrote them, for messages
 */
function describeRoots(roots) {
  return roots.length === 0
    ? 'none are declared'
    : roots.map((root) => `"${root}/"`).join(', ');
}

/**
 * The single-file references (a path used exactly as written, like a hero)
 * and the finding-code stem and wording each one has.
 *
 * @type {Readonly<Record<string, {stem: string, label: string}>>}
 */
const SINGLE_FILE_ORIGINS = Object.freeze({
  defaultImage: {
    stem: 'PUBLICATION_DEFAULT_IMAGE',
    label: 'the default social image',
  },
  brandMark: { stem: 'APPEARANCE_BRAND_MARK', label: 'the brand mark' },
  wordmark: { stem: 'APPEARANCE_WORDMARK', label: 'the wordmark' },
  socialImage: {
    stem: 'CONTENT_SOCIAL_IMAGE',
    label: 'the social image',
  },
  authorAvatar: { stem: 'AUTHOR_AVATAR', label: 'the author photo' },
  podcastCover: {
    stem: 'PUBLICATION_PODCAST_COVER',
    label: 'the podcast cover',
  },
});

/**
 * The finding code for an unusable reference: `MEDIA_REFERENCE_UNRESOLVED` for
 * a body image or hero, and for a single-file reference a code of its own,
 * for example `PUBLICATION_DEFAULT_IMAGE_MISSING`, `..._UNSUPPORTED_TYPE` (not
 * a raster image, SVG included) or `..._UNRESOLVED` (any other problem).
 *
 * @param {MediaOrigin} origin what refers to the image
 * @param {string} reason the problem's reason
 * @returns {string} the finding code
 */
function unresolvedCode(origin, reason) {
  const single = SINGLE_FILE_ORIGINS[origin];
  if (single === undefined) {
    return 'MEDIA_REFERENCE_UNRESOLVED';
  }
  if (reason === 'FILE_MISSING') {
    return `${single.stem}_MISSING`;
  }
  return reason === 'UNSUPPORTED_FORMAT'
    ? `${single.stem}_UNSUPPORTED_TYPE`
    : `${single.stem}_UNRESOLVED`;
}

/**
 * The finding for a reference that cannot be used.
 *
 * @param {MediaReference} reference the reference
 * @param {string | null} resolved the path it resolved to, when it did
 * @param {Problem} problem what is wrong
 * @param {readonly string[]} roots normalized asset roots
 * @returns {Finding} the finding
 */
function unresolvedFinding(reference, resolved, problem, roots) {
  const written = reference.source;
  const kind =
    reference.origin === 'hero'
      ? 'the hero image'
      : (SINGLE_FILE_ORIGINS[reference.origin]?.label ?? 'the image');
  const subject =
    written === null
      ? `the image "${reference.alt}"`
      : `${kind} "${written}"${resolved !== null && resolved !== written ? ` (the file "${resolved}")` : ''}`;
  const recovery =
    problem.reason === 'OUTSIDE_ASSET_ROOTS'
      ? `Move the file under a declared asset root (${describeRoots(roots)}), or add its folder to "assetRoots" in gala/repository.json.`
      : problem.reason === 'UNSUPPORTED_FORMAT'
        ? 'Use a PNG, JPEG, WebP, AVIF or GIF image (SVG is not allowed).'
        : 'Add the image as a file under an asset root declared in gala/repository.json (for example "assets/"), refer to it by its path from the repository root, or remove the reference.';
  return mediaFinding(
    unresolvedCode(reference.origin, problem.reason),
    `${reference.document}: ${subject} ${problem.explanation}.`,
    reference.document,
    {
      document: reference.document,
      path: written,
      origin: reference.origin,
      reason: problem.reason,
    },
    recovery,
  );
}

/**
 * Check one distinct path against the file system, up to the file's first
 * bytes: it has to exist, be a regular file (a symbolic link is never
 * followed) and, by its real location, sit inside an asset root that is itself
 * inside the repository.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} relativePath a well-formed repository-relative path under at
 *   least one asset root
 * @param {readonly string[]} roots normalized asset roots
 * @param {{real: Map<string, string | null>, repository: string}} realPaths
 *   memo of real root paths, and the real repository path
 * @returns {Promise<{size: number, head: Buffer} | Problem>} the file's size
 *   and first bytes, or why it cannot be used
 */
async function readAssetHead(
  repositoryDirectory,
  relativePath,
  roots,
  realPaths,
) {
  const absolute = path.join(repositoryDirectory, ...relativePath.split('/'));
  /** @type {import('node:fs').Stats} */
  let stats;
  try {
    stats = await lstat(absolute);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENAMETOOLONG') {
      return {
        reason: 'FILE_MISSING',
        explanation: 'does not exist in the repository',
      };
    }
    if (code === 'ELOOP') {
      return {
        reason: 'NOT_A_REGULAR_FILE',
        explanation: 'goes through a symbolic link loop',
      };
    }
    throw error;
  }
  if (stats.isSymbolicLink()) {
    return {
      reason: 'NOT_A_REGULAR_FILE',
      explanation: 'is a symbolic link, which is not followed',
    };
  }
  if (!stats.isFile()) {
    return {
      reason: 'NOT_A_REGULAR_FILE',
      explanation: 'is not a regular file',
    };
  }
  const realParent = await realpath(path.dirname(absolute));
  let contained = false;
  for (const root of rootsContaining(relativePath, roots)) {
    if (!realPaths.real.has(root)) {
      realPaths.real.set(
        root,
        await realpath(
          path.join(repositoryDirectory, ...root.split('/')),
        ).catch(() => null),
      );
    }
    const realRoot = realPaths.real.get(root);
    if (
      realRoot !== null &&
      realRoot !== undefined &&
      isWithin(realRoot, realPaths.repository) &&
      isWithin(realParent, realRoot)
    ) {
      contained = true;
      break;
    }
  }
  if (!contained) {
    return {
      reason: 'OUTSIDE_ASSET_ROOTS',
      explanation:
        'resolves outside its asset root through a symbolic link, which is not followed',
    };
  }
  const handle = await open(absolute, 'r');
  let head;
  try {
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
    head = buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  return { size: stats.size, head };
}

/**
 * Check one distinct image path against the file system.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} relativePath a well-formed repository-relative path under at
 *   least one asset root
 * @param {readonly string[]} roots normalized asset roots
 * @param {{real: Map<string, string | null>, repository: string}} realPaths
 *   memo of real root paths, and the real repository path
 * @returns {Promise<{size: number, mediaType: MediaFile['mediaType']} | Problem>}
 *   the file's size and format, or why it cannot be used
 */
async function inspectAsset(
  repositoryDirectory,
  relativePath,
  roots,
  realPaths,
) {
  const read = await readAssetHead(
    repositoryDirectory,
    relativePath,
    roots,
    realPaths,
  );
  if ('reason' in read) {
    return read;
  }
  const mediaType = sniffImageMediaType(read.head);
  if (mediaType === 'svg') {
    return {
      reason: 'UNSUPPORTED_FORMAT',
      explanation: 'is an SVG file; SVG is not allowed',
    };
  }
  if (mediaType === null) {
    return {
      reason: 'UNSUPPORTED_FORMAT',
      explanation:
        read.size === 0
          ? 'is empty'
          : 'is not a PNG, JPEG, WebP, AVIF or GIF image',
    };
  }
  return { size: read.size, mediaType };
}

/**
 * Check one distinct audio path against the file system: the checks of an
 * image, then the bytes have to be MP3 or M4A and the file name has to say so.
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} relativePath a well-formed repository-relative path under at
 *   least one asset root and ending in `.mp3` or `.m4a`
 * @param {readonly string[]} roots normalized asset roots
 * @param {{real: Map<string, string | null>, repository: string}} realPaths
 *   memo of real root paths, and the real repository path
 * @returns {Promise<{size: number, mediaType: AudioFile['mediaType']} | Problem>}
 *   the file's size and format, or why it cannot be used
 */
async function inspectAudioAsset(
  repositoryDirectory,
  relativePath,
  roots,
  realPaths,
) {
  const read = await readAssetHead(
    repositoryDirectory,
    relativePath,
    roots,
    realPaths,
  );
  if ('reason' in read) {
    return read;
  }
  const mediaType = sniffAudioMediaType(read.head);
  if (mediaType === null) {
    return {
      reason: 'UNSUPPORTED_FORMAT',
      explanation:
        read.size === 0 ? 'is empty' : 'is not an MP3 or M4A audio file',
    };
  }
  if (audioMediaTypeOfName(relativePath) !== mediaType) {
    return {
      reason: 'EXTENSION_MISMATCH',
      explanation: `ends in "${relativePath.slice(-4)}" but holds ${mediaType === 'audio/mpeg' ? 'MP3 audio, which has to end in .mp3' : 'M4A audio, which has to end in .m4a'}`,
    };
  }
  return { size: read.size, mediaType };
}

/**
 * Keep the first findings and say how many were left out.
 *
 * @param {Finding[]} findings every finding
 * @returns {Finding[]} at most {@link MAX_MEDIA_FINDINGS} findings
 */
function capFindings(findings) {
  if (findings.length <= MAX_MEDIA_FINDINGS) {
    return findings;
  }
  const kept = findings.slice(0, MAX_MEDIA_FINDINGS);
  const first = findings[0];
  kept.push(
    mediaFinding(
      /** @type {string} */ (first?.code),
      `${findings.length - MAX_MEDIA_FINDINGS} more finding(s) of the same kind are not listed.`,
      undefined,
      { omitted: findings.length - MAX_MEDIA_FINDINGS },
      /** @type {string} */ (first?.recovery),
    ),
  );
  return kept;
}

/**
 * @param {string} left a repository-relative path
 * @param {string} right a repository-relative path
 * @returns {number} UTF-8 byte-order comparison
 */
function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

/**
 * @typedef {{order: number, reference: MediaReference}} OrderedReference
 */

/**
 * @typedef {{order: number, finding: Finding}} OrderedFinding
 */

/**
 * Sort findings by the position of the reference they came from (the order
 * the documents were read in) and cap the list.
 *
 * @param {OrderedFinding[]} problems the findings with their reference position
 * @returns {Finding[]} the findings in reading order, capped
 */
function inReadingOrder(problems) {
  return capFindings(
    [...problems]
      .sort((left, right) => left.order - right.order)
      .map(({ finding }) => finding),
  );
}

/**
 * @param {string} located a well-formed repository path
 * @param {readonly string[]} roots normalized asset roots
 * @returns {{path: string} | {path: string, problem: Problem}} the path, with
 *   a problem when it is not under any declared asset root
 */
function underAssetRoot(located, roots) {
  return rootsContaining(located, roots).length > 0
    ? { path: located }
    : {
        path: located,
        problem: {
          reason: 'OUTSIDE_ASSET_ROOTS',
          explanation: `is not under an asset root declared in gala/repository.json (${describeRoots(roots)})`,
        },
      };
}

/**
 * Where a reference points, judged without touching the file system.
 *
 * @param {MediaReference} reference the reference
 * @param {readonly string[]} roots normalized asset roots
 * @returns {{path: string} | {path: string | null, problem: Problem}} the
 *   repository path it names, or the problem (with the path, when it got that far)
 */
function locate(reference, roots) {
  const { source } = reference;
  if (source === null) {
    return {
      path: null,
      problem: {
        reason: 'NO_SOURCE',
        explanation:
          'has no repository path (it is empty, or it is an external address, which is not supported)',
      },
    };
  }
  if (reference.origin !== 'body') {
    const problem = heroPathProblem(source);
    return problem === null
      ? underAssetRoot(source, roots)
      : { path: null, problem };
  }
  const resolved = resolveImageSource(source);
  return 'path' in resolved
    ? underAssetRoot(resolved.path, roots)
    : { path: null, problem: resolved };
}

/**
 * Sort the references into the ones that cannot be used (and why), and the
 * well-formed ones grouped by the path they resolve to. Pure: nothing is read
 * from disk.
 *
 * @param {readonly MediaReference[]} references every reference
 * @param {readonly string[]} roots normalized asset roots
 * @returns {{problems: OrderedFinding[], byPath: Map<string, OrderedReference[]>}}
 *   the unusable references, and the usable ones by path
 */
function classifyReferences(references, roots) {
  /** @type {OrderedFinding[]} */
  const problems = [];
  /** @type {Map<string, OrderedReference[]>} */
  const byPath = new Map();
  references.forEach((reference, order) => {
    const located = locate(reference, roots);
    if ('problem' in located) {
      problems.push({
        order,
        finding: unresolvedFinding(
          reference,
          located.path,
          located.problem,
          roots,
        ),
      });
      return;
    }
    const known = byPath.get(located.path);
    if (known === undefined) {
      byPath.set(located.path, [{ order, reference }]);
    } else {
      known.push({ order, reference });
    }
  });
  return { problems, byPath };
}

/**
 * The limits that need only file sizes and reference counts.
 *
 * @param {ReadonlyMap<string, number>} sizes size in bytes of each distinct file, by path
 * @param {ReadonlyMap<string, OrderedReference[]>} byPath who refers to each file
 * @param {Readonly<MediaLimits>} limits the ceilings
 * @returns {Finding[]} the findings, empty when every limit holds
 */
function limitFindings(sizes, byPath, limits) {
  /** @type {Finding[]} */
  const exceeded = [];
  let total = 0;
  for (const [relativePath, size] of sizes) {
    total += size;
    const references = byPath.get(relativePath) ?? [];
    const body = references.find(
      ({ reference }) => reference.origin === 'body',
    );
    if (size > limits.maxSourceBytes) {
      const document = references[0]?.reference.document;
      exceeded.push(
        mediaFinding(
          'MEDIA_LIMIT_EXCEEDED',
          `${document}: the image "${relativePath}" is ${size} bytes; an image may be at most ${limits.maxSourceBytes} bytes (10 MiB).`,
          document,
          {
            limit: 'IMAGE_BYTES',
            document,
            path: relativePath,
            bytes: size,
            max: limits.maxSourceBytes,
          },
          'Resize or compress the image, or replace it with a smaller file.',
        ),
      );
    } else if (body !== undefined && size > limits.maxBodyImageBytes) {
      const document = body.reference.document;
      exceeded.push(
        mediaFinding(
          'MEDIA_LIMIT_EXCEEDED',
          `${document}: the image "${relativePath}" is ${size} bytes; an image in the body of a document may be at most ${limits.maxBodyImageBytes} bytes (5 MiB). Only a hero image may be larger, up to ${limits.maxSourceBytes} bytes (10 MiB).`,
          document,
          {
            limit: 'BODY_IMAGE_BYTES',
            document,
            path: relativePath,
            bytes: size,
            max: limits.maxBodyImageBytes,
          },
          'Resize or compress the image, or replace it with a smaller file.',
        ),
      );
    }
  }
  if (total > limits.maxTotalBytes) {
    exceeded.push(
      mediaFinding(
        'MEDIA_LIMIT_EXCEEDED',
        `The ${sizes.size} images this publication refers to add up to ${total} bytes; together they may be at most ${limits.maxTotalBytes} bytes (256 MiB).`,
        undefined,
        { limit: 'TOTAL_BYTES', bytes: total, max: limits.maxTotalBytes },
        'Resize or compress images, or remove references to images you no longer need.',
      ),
    );
  }
  return exceeded;
}

/**
 * Documents that list more distinct body images than `media[]` can hold.
 *
 * @param {ReadonlyMap<string, OrderedReference[]>} byPath who refers to each file
 * @param {Readonly<MediaLimits>} limits the ceilings
 * @returns {Finding[]} one finding per such document
 */
function documentCountFindings(byPath, limits) {
  /** @type {Map<string, Set<string>>} */
  const pathsByDocument = new Map();
  for (const [relativePath, references] of byPath) {
    for (const { reference } of references) {
      if (reference.origin !== 'body') {
        continue;
      }
      const paths = pathsByDocument.get(reference.document) ?? new Set();
      paths.add(relativePath);
      pathsByDocument.set(reference.document, paths);
    }
  }
  /** @type {Finding[]} */
  const findings = [];
  for (const [document, paths] of pathsByDocument) {
    if (paths.size > limits.maxImagesPerDocument) {
      findings.push(
        mediaFinding(
          'MEDIA_LIMIT_EXCEEDED',
          `${document}: the document refers to ${paths.size} distinct images; one document may list at most ${limits.maxImagesPerDocument}.`,
          document,
          {
            limit: 'DOCUMENT_IMAGES',
            document,
            count: paths.size,
            max: limits.maxImagesPerDocument,
          },
          'Split the document, or remove images it does not need.',
        ),
      );
    }
  }
  return findings;
}

/**
 * Check every referenced image and digest it.
 *
 * On success `files` has each distinct file once, and `documents` has, for
 * each document that refers to images in its body, the entries of that
 * document's `media[]` ordered by the UTF-8 bytes of their path (a hero is
 * checked and counted like any image but is not in `documents`; it is
 * `frontmatter.hero.file`, looked up in `files`). On failure only `findings`
 * is non-empty: every unusable reference is reported together, in the order
 * the documents were read (so one run shows the whole list), and the limits
 * are only judged when every reference is usable.
 *
 * @param {object} options the inputs
 * @param {string} options.repositoryDirectory absolute repository root
 * @param {readonly {path: string}[] | undefined} options.assetRoots the
 *   `assetRoots` of `gala/repository.json`
 * @param {readonly MediaReference[]} options.references every reference from
 *   the documents that are part of the build
 * @param {Readonly<MediaLimits>} [options.limits] the ceilings (injectable for tests)
 * @returns {Promise<{files: Map<string, MediaFile>, documents: Map<string, MediaFile[]>, findings: Finding[]}>}
 *   the inventory, or the findings that make the build fail
 */
export async function resolveMediaReferences({
  repositoryDirectory,
  assetRoots,
  references,
  limits = MEDIA_LIMITS,
}) {
  const roots = normalizeAssetRoots(assetRoots);
  const { problems, byPath } = classifyReferences(references, roots);
  /** @type {Map<string, MediaFile>} */
  const files = new Map();
  /** @type {Map<string, MediaFile[]>} */
  const documents = new Map();
  /**
   * @param {Finding[]} findings what went wrong
   * @returns {{files: Map<string, MediaFile>, documents: Map<string, MediaFile[]>, findings: Finding[]}} a failed resolution
   */
  const failed = (findings) => ({ files, documents, findings });

  if (byPath.size > limits.maxDistinctImages) {
    return failed(
      problems.length > 0
        ? inReadingOrder(problems)
        : [
            mediaFinding(
              'MEDIA_LIMIT_EXCEEDED',
              `This publication refers to ${byPath.size} distinct images; the limit is ${limits.maxDistinctImages}.`,
              undefined,
              {
                limit: 'IMAGE_COUNT',
                count: byPath.size,
                max: limits.maxDistinctImages,
              },
              'Remove references to images you no longer need, or split the publication.',
            ),
          ],
    );
  }

  const paths = [...byPath.keys()].sort(compareUtf8);
  const realPaths = {
    real: /** @type {Map<string, string | null>} */ (new Map()),
    repository: await realpath(repositoryDirectory),
  };
  /** @type {Map<string, {size: number, mediaType: MediaFile['mediaType']}>} */
  const inspected = new Map();
  for (const relativePath of paths) {
    const result = await inspectAsset(
      repositoryDirectory,
      relativePath,
      roots,
      realPaths,
    );
    if ('size' in result) {
      inspected.set(relativePath, result);
      continue;
    }
    for (const { order, reference } of byPath.get(relativePath) ?? []) {
      problems.push({
        order,
        finding: unresolvedFinding(reference, relativePath, result, roots),
      });
    }
  }
  if (problems.length > 0) {
    return failed(inReadingOrder(problems));
  }

  const exceeded = [
    ...limitFindings(
      new Map([...inspected].map(([key, { size }]) => [key, size])),
      byPath,
      limits,
    ),
    ...documentCountFindings(byPath, limits),
  ];
  if (exceeded.length > 0) {
    return failed(capFindings(exceeded));
  }

  for (const relativePath of paths) {
    const bytes = await readFile(
      path.join(repositoryDirectory, ...relativePath.split('/')),
    );
    const { mediaType } = /** @type {{mediaType: MediaFile['mediaType']}} */ (
      inspected.get(relativePath)
    );
    files.set(relativePath, {
      path: relativePath,
      sourceDigest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
      mediaType,
      byteLength: bytes.byteLength,
    });
  }
  for (const [relativePath, references_] of byPath) {
    for (const { reference } of references_) {
      if (reference.origin !== 'body') {
        continue;
      }
      const entries = documents.get(reference.document) ?? [];
      if (!entries.some((entry) => entry.path === relativePath)) {
        entries.push(/** @type {MediaFile} */ (files.get(relativePath)));
      }
      documents.set(reference.document, entries);
    }
  }
  for (const entries of documents.values()) {
    entries.sort((left, right) => compareUtf8(left.path, right.path));
  }
  return { files, documents, findings: [] };
}

/**
 * Where an audio reference points, judged without touching the file system.
 * The path is used exactly as written.
 *
 * @param {AudioReference} reference the reference
 * @param {readonly string[]} roots normalized asset roots
 * @returns {{path: string} | {problem: Problem}} the repository path it names,
 *   or the problem
 */
function locateAudio(reference, roots) {
  const { source } = reference;
  const malformed = audioPathProblem(source);
  if (malformed !== null) {
    return { problem: malformed };
  }
  const located = underAssetRoot(source, roots);
  if ('problem' in located) {
    return { problem: located.problem };
  }
  if (audioMediaTypeOfName(source) === null) {
    return {
      problem: {
        reason: 'UNSUPPORTED_FORMAT',
        explanation: 'does not end in .mp3 or .m4a',
      },
    };
  }
  return { path: source };
}

/**
 * The finding for an audio reference that cannot be used.
 *
 * @param {AudioReference} reference the reference
 * @param {Problem} problem what is wrong
 * @param {readonly string[]} roots normalized asset roots
 * @returns {Finding} the finding
 */
function audioUnresolvedFinding(reference, problem, roots) {
  const recovery =
    problem.reason === 'OUTSIDE_ASSET_ROOTS'
      ? `Move the file under a declared asset root (${describeRoots(roots)}), or add its folder to "assetRoots" in gala/repository.json.`
      : problem.reason === 'UNSUPPORTED_FORMAT'
        ? 'Use an MP3 file (.mp3) or an M4A file (.m4a).'
        : problem.reason === 'EXTENSION_MISMATCH'
          ? "Rename the file, and the post's listen.audio, to the ending that matches its contents (.mp3 for MP3, .m4a for M4A), or export the audio again in the format its name claims."
          : 'Add the audio as a file under an asset root declared in gala/repository.json (for example "assets/listen/"), refer to it by its path from the repository root in listen.audio, or remove the listen member from the post.';
  return mediaFinding(
    'MEDIA_REFERENCE_UNRESOLVED',
    `${reference.document}: the listen audio "${reference.source}" ${problem.explanation}.`,
    reference.document,
    {
      document: reference.document,
      path: reference.source,
      origin: 'listen',
      pointer: LISTEN_AUDIO_POINTER,
      reason: problem.reason,
    },
    recovery,
  );
}

/**
 * @param {number} bytes a limit in bytes
 * @returns {string} the limit for a message: the bytes, and the MiB when whole
 */
function describeBytes(bytes) {
  return bytes % 1_048_576 === 0
    ? `${bytes} bytes (${bytes / 1_048_576} MiB)`
    : `${bytes} bytes`;
}

/**
 * The limits that need only audio file sizes.
 *
 * @param {ReadonlyMap<string, {size: number}>} inspected the size of each distinct file, by path
 * @param {ReadonlyMap<string, {order: number, reference: AudioReference}[]>} byPath who refers to each file
 * @param {Readonly<AudioLimits>} limits the ceilings
 * @returns {Finding[]} the findings, empty when every limit holds
 */
function audioLimitFindings(inspected, byPath, limits) {
  /** @type {Finding[]} */
  const exceeded = [];
  let total = 0;
  for (const [relativePath, { size }] of inspected) {
    total += size;
    if (size > limits.maxFileBytes) {
      const document = /** @type {string} */ (
        byPath.get(relativePath)?.[0]?.reference.document
      );
      exceeded.push(
        mediaFinding(
          'MEDIA_LIMIT_EXCEEDED',
          `${document}: the audio file "${relativePath}" is ${size} bytes; an audio file may be at most ${describeBytes(limits.maxFileBytes)}.`,
          document,
          {
            limit: 'AUDIO_BYTES',
            document,
            path: relativePath,
            bytes: size,
            max: limits.maxFileBytes,
            pointer: LISTEN_AUDIO_POINTER,
          },
          'Encode the audio at a lower bitrate or trim it, or replace it with a smaller file.',
        ),
      );
    }
  }
  if (total > limits.maxTotalBytes) {
    exceeded.push(
      mediaFinding(
        'MEDIA_LIMIT_EXCEEDED',
        `The ${inspected.size} audio files this publication refers to add up to ${total} bytes; together they may be at most ${describeBytes(limits.maxTotalBytes)}.`,
        undefined,
        {
          limit: 'AUDIO_TOTAL_BYTES',
          bytes: total,
          max: limits.maxTotalBytes,
          pointer: LISTEN_AUDIO_POINTER,
        },
        'Encode the episodes at a lower bitrate, or remove the listen member from posts whose audio you no longer need.',
      ),
    );
  }
  return exceeded;
}

/**
 * Check the audio file every article's `listen.audio` names and digest it.
 *
 * On success `files` has each distinct file once (a file that two posts name
 * is inspected and digested once), ordered by the UTF-8 bytes of its path. On
 * failure only `findings` is non-empty: every unusable reference is reported
 * together, in the order the documents were read, and the limits are only
 * judged when every reference is usable. The bytes stay on disk for the
 * template; `bytes` and `sha256` describe the file as intake read it.
 *
 * @param {object} options the inputs
 * @param {string} options.repositoryDirectory absolute repository root
 * @param {readonly {path: string}[] | undefined} options.assetRoots the
 *   `assetRoots` of `gala/repository.json`
 * @param {readonly AudioReference[]} options.references every audio reference
 *   from the documents that are part of the build
 * @param {Readonly<AudioLimits>} [options.limits] the ceilings (injectable for tests)
 * @returns {Promise<{files: Map<string, AudioFile>, findings: Finding[]}>} the
 *   inventory, or the findings that make the build fail
 */
export async function resolveListenAudio({
  repositoryDirectory,
  assetRoots,
  references,
  limits = LISTEN_AUDIO_LIMITS,
}) {
  const roots = normalizeAssetRoots(assetRoots);
  /** @type {OrderedFinding[]} */
  const problems = [];
  /** @type {Map<string, {order: number, reference: AudioReference}[]>} */
  const byPath = new Map();
  references.forEach((reference, order) => {
    const located = locateAudio(reference, roots);
    if ('problem' in located) {
      problems.push({
        order,
        finding: audioUnresolvedFinding(reference, located.problem, roots),
      });
      return;
    }
    const known = byPath.get(located.path);
    if (known === undefined) {
      byPath.set(located.path, [{ order, reference }]);
    } else {
      known.push({ order, reference });
    }
  });
  /** @type {Map<string, AudioFile>} */
  const files = new Map();

  const realPaths = {
    real: /** @type {Map<string, string | null>} */ (new Map()),
    repository: await realpath(repositoryDirectory),
  };
  /** @type {Map<string, {size: number, mediaType: AudioFile['mediaType']}>} */
  const inspected = new Map();
  for (const relativePath of [...byPath.keys()].sort(compareUtf8)) {
    const result = await inspectAudioAsset(
      repositoryDirectory,
      relativePath,
      roots,
      realPaths,
    );
    if ('size' in result) {
      inspected.set(relativePath, result);
      continue;
    }
    for (const { order, reference } of byPath.get(relativePath) ?? []) {
      problems.push({
        order,
        finding: audioUnresolvedFinding(reference, result, roots),
      });
    }
  }
  if (problems.length > 0) {
    return { files, findings: inReadingOrder(problems) };
  }

  const exceeded = audioLimitFindings(inspected, byPath, limits);
  if (exceeded.length > 0) {
    return { files, findings: capFindings(exceeded) };
  }

  for (const [relativePath, { mediaType }] of inspected) {
    const bytes = await readFile(
      path.join(repositoryDirectory, ...relativePath.split('/')),
    );
    files.set(relativePath, {
      sourcePath: relativePath,
      mediaType,
      bytes: bytes.byteLength,
      sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    });
  }
  return { files, findings: [] };
}

/**
 * @typedef {object} FileLimits
 * @property {number} maxFileBytes largest admitted PDF, in bytes
 * @property {number} maxEntriesPerDocument most entries one document's `media[]` may hold, images and PDFs together
 */

/**
 * PDF ceilings, equal to the template's (`media/files.js`,
 * `MAX_CONTENT_FILE_BYTES`: 10 MiB a file) and to the installed schema's
 * `contentBuildMediaFile` bounds (`byteLength` at most 10 MiB for
 * `application/pdf`, and at most 200 entries in one document's `media[]`,
 * counted over images and PDFs together). `test/content-media.test.js` keeps
 * them equal to the schema.
 *
 * @type {Readonly<FileLimits>}
 */
export const CONTENT_FILE_LIMITS = Object.freeze({
  maxFileBytes: 10_485_760,
  maxEntriesPerDocument: 200,
});

/** The `media[]` media type a `file` block resolves to. */
export const CONTENT_FILE_MEDIA_TYPE = 'application/pdf';

/** The signature every PDF opens with. */
const PDF_SIGNATURE = '%PDF-';

/**
 * Every `file` block's link in a policy-conformant body: the card the
 * template's render policy writes (`template/src/core/internal/media/
 * content-files.js` reads the same shape).
 */
const FILE_BLOCK_LINK =
  /<figure class="g-file" data-gala-block="file"><a href="([^"]*)">/gu;

/**
 * What a `file` block of a document body names.
 *
 * @typedef {object} FileReference
 * @property {string} document repository-relative path of the document whose body holds the block
 * @property {string} source the block's link as written (entities decoded)
 */

/**
 * One PDF as the build input lists it (a `content[].media[]` entry).
 *
 * @typedef {object} PdfFile
 * @property {string} path repository-relative path
 * @property {string} sourceDigest `sha256:` plus 64 lowercase hexadecimal characters
 * @property {'application/pdf'} mediaType always `application/pdf`
 * @property {number} byteLength the file's size in bytes
 */

/**
 * List the `file` blocks of a sanitized HTML body in document order.
 *
 * The input must be `normalizeAuthoredMarkdown` output. A `file` block that is
 * malformed is an ordinary code block there, and code is escaped text, so only
 * a real card matches.
 *
 * @param {string} html the sanitized HTML body
 * @returns {string[]} the link of each block, entities decoded; the
 *   percent-escapes are still in place (they are decoded by the path rule)
 */
export function findFileBlockSources(html) {
  return [...html.matchAll(FILE_BLOCK_LINK)].map(([, href]) =>
    decodeAttribute(/** @type {string} */ (href)),
  );
}

/**
 * Merge a document's image entries and PDF entries into one `media[]` list,
 * ordered by the UTF-8 bytes of their path.
 *
 * @param {readonly MediaFile[]} images the document's image entries
 * @param {readonly PdfFile[]} files the document's PDF entries
 * @returns {(MediaFile | PdfFile)[]} the merged list
 */
export function mergeMediaEntries(images, files) {
  return [...images, ...files].sort((left, right) =>
    compareUtf8(left.path, right.path),
  );
}

/**
 * Where a `file` block points, judged without touching the file system. The
 * path rule is the one a body image uses (the renderer's own), and the name
 * must end in `.pdf` like the block grammar says.
 *
 * @param {FileReference} reference the reference
 * @param {readonly string[]} roots normalized asset roots
 * @returns {{path: string} | {problem: Problem}} the repository path it names,
 *   or the problem
 */
function locateFile(reference, roots) {
  const resolved = resolveImageSource(reference.source);
  if (!('path' in resolved)) {
    return { problem: resolved };
  }
  if (!/\.pdf$/iu.test(resolved.path)) {
    return {
      problem: {
        reason: 'UNSUPPORTED_FORMAT',
        explanation: 'does not end in .pdf; a file block links a PDF',
      },
    };
  }
  const located = underAssetRoot(resolved.path, roots);
  return 'problem' in located ? { problem: located.problem } : located;
}

/**
 * The finding for a `file` block that cannot be used.
 *
 * @param {FileReference} reference the reference
 * @param {Problem} problem what is wrong
 * @param {readonly string[]} roots normalized asset roots
 * @returns {Finding} the finding
 */
function fileUnresolvedFinding(reference, problem, roots) {
  const recovery =
    problem.reason === 'OUTSIDE_ASSET_ROOTS'
      ? `Move the file under a declared asset root (${describeRoots(roots)}), or add its folder to "assetRoots" in gala/repository.json.`
      : problem.reason === 'UNSUPPORTED_FORMAT'
        ? 'Link a PDF file (.pdf whose contents start with %PDF-), or remove the file block.'
        : 'Add the PDF as a file under an asset root declared in gala/repository.json (for example "assets/files/"), write its path from the repository root in the file block, or remove the block.';
  return mediaFinding(
    'MEDIA_REFERENCE_UNRESOLVED',
    `${reference.document}: the file "${reference.source}" ${problem.explanation}.`,
    reference.document,
    {
      document: reference.document,
      path: reference.source,
      origin: 'file',
      reason: problem.reason,
    },
    recovery,
  );
}

/**
 * Check one distinct PDF path against the file system: the checks of an
 * image, then the bytes have to open with `%PDF-` (never the file name).
 *
 * @param {string} repositoryDirectory absolute repository root
 * @param {string} relativePath a well-formed repository-relative path under at
 *   least one asset root and ending in `.pdf`
 * @param {readonly string[]} roots normalized asset roots
 * @param {{real: Map<string, string | null>, repository: string}} realPaths
 *   memo of real root paths, and the real repository path
 * @returns {Promise<{size: number} | Problem>} the file's size, or why it
 *   cannot be used
 */
async function inspectPdfAsset(
  repositoryDirectory,
  relativePath,
  roots,
  realPaths,
) {
  const read = await readAssetHead(
    repositoryDirectory,
    relativePath,
    roots,
    realPaths,
  );
  if ('reason' in read) {
    return read;
  }
  if (read.head.subarray(0, 5).toString('latin1') !== PDF_SIGNATURE) {
    return {
      reason: 'UNSUPPORTED_FORMAT',
      explanation:
        read.size === 0
          ? 'is empty'
          : 'is not a PDF (it does not start with %PDF-)',
    };
  }
  return { size: read.size };
}

/**
 * The limits that need only PDF file sizes and the count of a document's
 * `media[]` entries.
 *
 * @param {ReadonlyMap<string, {size: number}>} inspected the size of each distinct file, by path
 * @param {ReadonlyMap<string, {order: number, reference: FileReference}[]>} byPath who refers to each file
 * @param {ReadonlyMap<string, number>} imageCounts the image entries of each document's `media[]`
 * @param {Readonly<FileLimits>} limits the ceilings
 * @returns {Finding[]} the findings, empty when every limit holds
 */
function fileLimitFindings(inspected, byPath, imageCounts, limits) {
  /** @type {Finding[]} */
  const exceeded = [];
  /** @type {Map<string, Set<string>>} */
  const pathsByDocument = new Map();
  for (const [relativePath, { size }] of inspected) {
    const references = byPath.get(relativePath) ?? [];
    for (const { reference } of references) {
      const paths = pathsByDocument.get(reference.document) ?? new Set();
      paths.add(relativePath);
      pathsByDocument.set(reference.document, paths);
    }
    if (size > limits.maxFileBytes) {
      const document = /** @type {string} */ (
        references[0]?.reference.document
      );
      exceeded.push(
        mediaFinding(
          'MEDIA_LIMIT_EXCEEDED',
          `${document}: the file "${relativePath}" is ${size} bytes; a PDF may be at most ${describeBytes(limits.maxFileBytes)}.`,
          document,
          {
            limit: 'FILE_BYTES',
            document,
            path: relativePath,
            bytes: size,
            max: limits.maxFileBytes,
          },
          'Compress the PDF or split it, or replace it with a smaller file.',
        ),
      );
    }
  }
  for (const [document, paths] of pathsByDocument) {
    const count = paths.size + (imageCounts.get(document) ?? 0);
    if (count > limits.maxEntriesPerDocument) {
      exceeded.push(
        mediaFinding(
          'MEDIA_LIMIT_EXCEEDED',
          `${document}: the document lists ${count} images and files together; one document may list at most ${limits.maxEntriesPerDocument}.`,
          document,
          {
            limit: 'DOCUMENT_IMAGES',
            document,
            count,
            max: limits.maxEntriesPerDocument,
          },
          'Split the document, or remove images and files it does not need.',
        ),
      );
    }
  }
  return exceeded;
}

/**
 * Check the PDF every `file` block of a document body names and digest it.
 *
 * On success `files` has each distinct PDF once (a file that two documents
 * name is inspected and digested once) and `documents` has, for each document
 * with `file` blocks, its PDF entries ordered by the UTF-8 bytes of their path;
 * the caller merges them into that document's `media[]` with
 * {@link mergeMediaEntries}, which is the inventory the template resolves the
 * block's link against (`media/content-files.js`). On failure only `findings`
 * is non-empty: every unusable reference is reported together, in the order the
 * documents were read, and the limits are only judged when every reference is
 * usable. The bytes stay on disk for the template, which checks them against
 * the digest and length stated here.
 *
 * @param {object} options the inputs
 * @param {string} options.repositoryDirectory absolute repository root
 * @param {readonly {path: string}[] | undefined} options.assetRoots the
 *   `assetRoots` of `gala/repository.json`
 * @param {readonly FileReference[]} options.references every `file` block from
 *   the documents that are part of the build
 * @param {ReadonlyMap<string, number>} [options.imageCounts] how many image
 *   entries each document's `media[]` already holds (the 200-entry bound
 *   counts images and PDFs together)
 * @param {Readonly<FileLimits>} [options.limits] the ceilings (injectable for tests)
 * @returns {Promise<{files: Map<string, PdfFile>, documents: Map<string, PdfFile[]>, findings: Finding[]}>}
 *   the inventory, or the findings that make the build fail
 */
export async function resolveContentFiles({
  repositoryDirectory,
  assetRoots,
  references,
  imageCounts = new Map(),
  limits = CONTENT_FILE_LIMITS,
}) {
  const roots = normalizeAssetRoots(assetRoots);
  /** @type {OrderedFinding[]} */
  const problems = [];
  /** @type {Map<string, {order: number, reference: FileReference}[]>} */
  const byPath = new Map();
  references.forEach((reference, order) => {
    const located = locateFile(reference, roots);
    if ('problem' in located) {
      problems.push({
        order,
        finding: fileUnresolvedFinding(reference, located.problem, roots),
      });
      return;
    }
    const known = byPath.get(located.path);
    if (known === undefined) {
      byPath.set(located.path, [{ order, reference }]);
    } else {
      known.push({ order, reference });
    }
  });
  /** @type {Map<string, PdfFile>} */
  const files = new Map();
  /** @type {Map<string, PdfFile[]>} */
  const documents = new Map();

  const realPaths = {
    real: /** @type {Map<string, string | null>} */ (new Map()),
    repository: await realpath(repositoryDirectory),
  };
  /** @type {Map<string, {size: number}>} */
  const inspected = new Map();
  for (const relativePath of [...byPath.keys()].sort(compareUtf8)) {
    const result = await inspectPdfAsset(
      repositoryDirectory,
      relativePath,
      roots,
      realPaths,
    );
    if ('size' in result) {
      inspected.set(relativePath, result);
      continue;
    }
    for (const { order, reference } of byPath.get(relativePath) ?? []) {
      problems.push({
        order,
        finding: fileUnresolvedFinding(reference, result, roots),
      });
    }
  }
  if (problems.length > 0) {
    return { files, documents, findings: inReadingOrder(problems) };
  }

  const exceeded = fileLimitFindings(inspected, byPath, imageCounts, limits);
  if (exceeded.length > 0) {
    return { files, documents, findings: capFindings(exceeded) };
  }

  for (const relativePath of inspected.keys()) {
    const bytes = await readFile(
      path.join(repositoryDirectory, ...relativePath.split('/')),
    );
    files.set(relativePath, {
      path: relativePath,
      sourceDigest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
      mediaType: CONTENT_FILE_MEDIA_TYPE,
      byteLength: bytes.byteLength,
    });
  }
  for (const [relativePath, references_] of byPath) {
    for (const { reference } of references_) {
      const entries = documents.get(reference.document) ?? [];
      if (!entries.some((entry) => entry.path === relativePath)) {
        entries.push(/** @type {PdfFile} */ (files.get(relativePath)));
      }
      documents.set(reference.document, entries);
    }
  }
  for (const entries of documents.values()) {
    entries.sort((left, right) => compareUtf8(left.path, right.path));
  }
  return { files, documents, findings: [] };
}

/** The podcast cover's side range, in pixels (the template's rule). */
export const PODCAST_COVER_PIXELS = Object.freeze({ min: 1400, max: 3000 });

const PNG_COLOR_TYPES = new Set([0, 2, 3, 4, 6]);

/**
 * The pixel size of a PNG, when the file is one the template's decoder
 * (`png-codec.js`) can read as far as its structure shows: IHDR first and 13
 * bytes long, 8-bit samples, a colour type it converts, compression and
 * filter method 0, no interlacing, well-formed chunks to an IEND that ends the
 * file, an IDAT, and a PLTE for a palette image. Chunk CRCs and the deflated
 * pixels are not read, so a file that fails inside the decoder still passes.
 *
 * @param {Buffer} bytes the whole file
 * @returns {{width: number, height: number} | null} the size, or `null`
 */
function readPngSize(bytes) {
  let offset = 8;
  let size = null;
  let colorType = -1;
  let seenIdat = false;
  let seenPalette = false;
  for (let index = 0; offset + 12 <= bytes.length; index += 1) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const dataStart = offset + 8;
    if (length > bytes.length - dataStart - 4) {
      return null;
    }
    if (index === 0) {
      if (type !== 'IHDR' || length !== 13) {
        return null;
      }
      colorType = bytes[dataStart + 9] ?? -1;
      if (
        bytes[dataStart + 8] !== 8 ||
        !PNG_COLOR_TYPES.has(colorType) ||
        bytes[dataStart + 10] !== 0 ||
        bytes[dataStart + 11] !== 0 ||
        bytes[dataStart + 12] !== 0
      ) {
        return null;
      }
      size = {
        width: bytes.readUInt32BE(dataStart),
        height: bytes.readUInt32BE(dataStart + 4),
      };
    } else if (type === 'IDAT') {
      seenIdat = true;
    } else if (type === 'PLTE') {
      seenPalette = true;
    }
    offset = dataStart + length + 4;
    if (type === 'IEND') {
      return offset === bytes.length &&
        size !== null &&
        seenIdat &&
        (colorType !== 3 || seenPalette)
        ? size
        : null;
    }
  }
  return null;
}

/**
 * The pixel size of a JPEG, when the file is one the template's decoder
 * (`jpeg-js`) reads as far as the marker structure shows. The segments are
 * walked by their stated lengths (so a frame inside an EXIF thumbnail is never
 * seen) and the entropy-coded data of each scan is passed over by looking for
 * the next marker, to the end-of-image marker. The file must hold exactly one
 * baseline (`C0`), extended (`C1`) or progressive (`C2`) frame, before the
 * first scan, of 1, 3 or 4 components (4 only with an Adobe `APP14` segment),
 * each with non-zero sampling factors. The scan data itself is not decoded.
 *
 * @param {Buffer} bytes the whole file
 * @returns {{width: number, height: number} | null} the size, or `null`
 */
function readJpegSize(bytes) {
  let offset = 2;
  let size = null;
  let frames = 0;
  let components = 0;
  let adobe = false;
  let scanned = false;
  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      return null;
    }
    const marker = /** @type {number} */ (bytes[offset + 1]);
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd9) {
      return frames === 1 &&
        scanned &&
        size !== null &&
        validComponents(components, adobe)
        ? size
        : null;
    }
    if (marker === 0x00) {
      return null;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > bytes.length) {
      return null;
    }
    const length = bytes.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) {
      return null;
    }
    const payload = offset + 4;
    if (marker >= 0xc0 && marker <= 0xc2) {
      // Precision, height, width, component count, then 3 bytes a component.
      if (scanned || length < 8) {
        return null;
      }
      components = bytes[payload + 5] ?? 0;
      if (length !== 8 + 3 * components) {
        return null;
      }
      for (let index = 0; index < components; index += 1) {
        const sampling = bytes[payload + 7 + 3 * index] ?? 0;
        if (sampling >> 4 === 0 || (sampling & 15) === 0) {
          return null;
        }
      }
      frames += 1;
      size ??= {
        height: bytes.readUInt16BE(payload + 1),
        width: bytes.readUInt16BE(payload + 3),
      };
    } else if (
      marker >= 0xc3 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return null;
    } else if (
      marker === 0xee &&
      length >= 8 &&
      bytes.toString('latin1', payload, payload + 6) === 'Adobe\0'
    ) {
      adobe = true;
    }
    offset = end;
    if (marker === 0xda) {
      if (frames === 0) {
        return null;
      }
      scanned = true;
      // Entropy-coded data: a 0xFF is followed by 0x00 (a stuffed byte), a
      // restart marker, or the next real marker.
      while (offset + 1 < bytes.length) {
        const next = /** @type {number} */ (bytes[offset + 1]);
        if (
          bytes[offset] === 0xff &&
          next !== 0x00 &&
          !(next >= 0xd0 && next <= 0xd7)
        ) {
          break;
        }
        offset += 1;
      }
    }
  }
  return null;
}

/**
 * @param {number} components the frame's component count
 * @param {boolean} adobe whether an Adobe `APP14` segment was seen
 * @returns {boolean} whether `jpeg-js` colour-converts that many components
 */
function validComponents(components, adobe) {
  return components === 1 || components === 3 || (components === 4 && adobe);
}

/**
 * The pixel size a PNG or JPEG states in its header, without decoding it, and
 * only for a file whose structure the template's decoders accept: `null` for
 * anything else (see {@link readPngSize} and {@link readJpegSize}). Every read
 * is bounds-checked against the buffer and the walk is linear in its length.
 *
 * @param {Buffer} bytes the whole file
 * @param {'image/png' | 'image/jpeg'} mediaType the format sniffed from the bytes
 * @returns {{width: number, height: number} | null} the size, or `null` when the header cannot be read
 */
export function readImageSize(bytes, mediaType) {
  if (mediaType === 'image/png') {
    return bytes.length < 45 ? null : readPngSize(bytes);
  }
  return bytes.length < 4 ? null : readJpegSize(bytes);
}

/**
 * Judge the podcast cover the way the template will, without failing the
 * publish: the file is checked like any single-file image (a path under an
 * `assetRoots` entry, a regular file, the size ceilings), and then has to be a
 * PNG or JPEG by its bytes and square, 1400 to 3000 pixels a side. The caller
 * leaves the podcast out of the build input when it is not usable.
 *
 * @param {object} options the inputs
 * @param {string} options.repositoryDirectory absolute repository root
 * @param {readonly {path: string}[] | undefined} options.assetRoots the `assetRoots` of `gala/repository.json`
 * @param {string} options.source the cover path as authored
 * @param {string} options.document the document that names it
 * @returns {Promise<{resolved: false, why: string} | {resolved: true, usable: boolean, why?: string}>}
 *   `resolved: false` when the file cannot be used as an image at all (absent,
 *   outside the asset roots, not an image, over a ceiling); `resolved: true`
 *   when it can, with `usable` false and `why` when the template would refuse
 *   it as a cover (not PNG or JPEG, unreadable header, not square, wrong size)
 */
export async function judgePodcastCover({
  repositoryDirectory,
  assetRoots,
  source,
  document,
}) {
  const resolved = await resolveMediaReferences({
    repositoryDirectory,
    assetRoots,
    references: [{ document, origin: 'podcastCover', source, alt: '' }],
  });
  if (resolved.findings.length > 0) {
    return {
      resolved: false,
      why: resolved.findings[0]?.detail ?? 'the file cannot be used',
    };
  }
  const file = [...resolved.files.values()][0];
  if (
    file === undefined ||
    (file.mediaType !== 'image/png' && file.mediaType !== 'image/jpeg')
  ) {
    return {
      resolved: true,
      usable: false,
      why: `"${source}" is not a PNG or JPEG image`,
    };
  }
  const bytes = await readFile(
    path.join(repositoryDirectory, ...file.path.split('/')),
  );
  const size = readImageSize(bytes, file.mediaType);
  if (size === null) {
    return {
      resolved: true,
      usable: false,
      why: `the size of "${source}" cannot be read from its header`,
    };
  }
  const { min, max } = PODCAST_COVER_PIXELS;
  if (size.width !== size.height || size.width < min || size.width > max) {
    return {
      resolved: true,
      usable: false,
      why: `"${source}" is ${size.width} by ${size.height} pixels; the cover must be square, ${min} to ${max} pixels a side`,
    };
  }
  return { resolved: true, usable: true };
}
