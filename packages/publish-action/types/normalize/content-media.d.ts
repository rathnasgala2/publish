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
export function findImageSources(html: string): {
    src: string | null;
    alt: string;
}[];
/**
 * Normalize the `assetRoots` of `gala/repository.json` for comparison: no
 * leading or trailing slash, no empty entry, no duplicate.
 *
 * @param {readonly {path: string}[] | undefined} assetRoots the declared roots
 * @returns {string[]} the normalized root directories
 */
export function normalizeAssetRoots(assetRoots: readonly {
    path: string;
}[] | undefined): string[];
/**
 * Turn an `<img src>` (entities already decoded) into the repository path it
 * names, by the renderer's rule (see the module documentation).
 *
 * @param {string} source the `src` value
 * @returns {{path: string} | Problem} the path, or why there is none
 */
export function resolveImageSource(source: string): {
    path: string;
} | Problem;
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
export function heroPathProblem(value: string): Problem | null;
/**
 * Why a front matter `listen.audio` path cannot be used as written, or `null`
 * when it can. The rules are the hero path's (`heroPathProblem`), worded for an
 * audio file.
 *
 * @param {string} value the front matter `listen.audio`
 * @returns {Problem | null} the problem, or `null` when it is well formed
 */
export function audioPathProblem(value: string): Problem | null;
/**
 * Recognize an image format from a file's first bytes (the same signatures
 * as the renderer: never the file name).
 *
 * @param {Buffer} head the first bytes of the file
 * @returns {MediaFile['mediaType'] | 'svg' | null} the media type, `'svg'`
 *   for markup that looks like SVG/XML, or `null` for anything else
 */
export function sniffImageMediaType(head: Buffer): MediaFile["mediaType"] | "svg" | null;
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
export function sniffAudioMediaType(head: Buffer): AudioFile["mediaType"] | null;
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
export function resolveMediaReferences({ repositoryDirectory, assetRoots, references, limits, }: {
    repositoryDirectory: string;
    assetRoots: readonly {
        path: string;
    }[] | undefined;
    references: readonly MediaReference[];
    limits?: Readonly<MediaLimits> | undefined;
}): Promise<{
    files: Map<string, MediaFile>;
    documents: Map<string, MediaFile[]>;
    findings: Finding[];
}>;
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
export function resolveListenAudio({ repositoryDirectory, assetRoots, references, limits, }: {
    repositoryDirectory: string;
    assetRoots: readonly {
        path: string;
    }[] | undefined;
    references: readonly AudioReference[];
    limits?: Readonly<AudioLimits> | undefined;
}): Promise<{
    files: Map<string, AudioFile>;
    findings: Finding[];
}>;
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
export function findFileBlockSources(html: string): string[];
/**
 * Merge a document's image entries and PDF entries into one `media[]` list,
 * ordered by the UTF-8 bytes of their path.
 *
 * @param {readonly MediaFile[]} images the document's image entries
 * @param {readonly PdfFile[]} files the document's PDF entries
 * @returns {(MediaFile | PdfFile)[]} the merged list
 */
export function mergeMediaEntries(images: readonly MediaFile[], files: readonly PdfFile[]): (MediaFile | PdfFile)[];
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
export function resolveContentFiles({ repositoryDirectory, assetRoots, references, imageCounts, limits, }: {
    repositoryDirectory: string;
    assetRoots: readonly {
        path: string;
    }[] | undefined;
    references: readonly FileReference[];
    imageCounts?: ReadonlyMap<string, number> | undefined;
    limits?: Readonly<FileLimits> | undefined;
}): Promise<{
    files: Map<string, PdfFile>;
    documents: Map<string, PdfFile[]>;
    findings: Finding[];
}>;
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
export function readImageSize(bytes: Buffer, mediaType: "image/png" | "image/jpeg"): {
    width: number;
    height: number;
} | null;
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
export function judgePodcastCover({ repositoryDirectory, assetRoots, source, document, }: {
    repositoryDirectory: string;
    assetRoots: readonly {
        path: string;
    }[] | undefined;
    source: string;
    document: string;
}): Promise<{
    resolved: false;
    why: string;
} | {
    resolved: true;
    usable: boolean;
    why?: string;
}>;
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
export const MEDIA_LIMITS: Readonly<MediaLimits>;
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
export const LISTEN_AUDIO_LIMITS: Readonly<AudioLimits>;
/** The JSON pointer, into an article's front matter, of its audio reference. */
export const LISTEN_AUDIO_POINTER: "/listen/audio";
/** Most findings one intake failure reports; the rest are counted, not listed. */
export const MAX_MEDIA_FINDINGS: 50;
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
export const CONTENT_FILE_LIMITS: Readonly<FileLimits>;
/** The `media[]` media type a `file` block resolves to. */
export const CONTENT_FILE_MEDIA_TYPE: "application/pdf";
/** The podcast cover's side range, in pixels (the template's rule). */
export const PODCAST_COVER_PIXELS: Readonly<{
    min: 1400;
    max: 3000;
}>;
export type MediaOrigin = "body" | "hero" | "defaultImage" | "brandMark" | "wordmark" | "socialImage" | "podcastCover" | "authorAvatar";
export type MediaReference = {
    /**
     * repository-relative path of the document that refers to the image
     */
    document: string;
    /**
     * what refers to the image: a body image, the front matter hero, or one of the single-file references (`defaultImage` of publication.json, `brandMark`/`wordmark` of appearance.json, `socialImage` of the front matter, `podcastCover` of publication.json's `listen.podcast.cover`, `authorAvatar` of an author file's `avatarRef`)
     */
    origin: MediaOrigin;
    /**
     * the reference as written (an `<img src>` with entities decoded, or a hero path); `null` when the image has no usable address
     */
    source: string | null;
    /**
     * the image's alternative text, for messages
     */
    alt: string;
};
/**
 * One image file as the build input lists it.
 */
export type MediaFile = {
    /**
     * repository-relative path
     */
    path: string;
    /**
     * `sha256:` plus 64 lowercase hexadecimal characters
     */
    sourceDigest: string;
    /**
     * the format, from the file's bytes
     */
    mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/avif" | "image/gif";
    /**
     * the file's size in bytes
     */
    byteLength: number;
};
/**
 * What an article's front matter `listen.audio` names.
 */
export type AudioReference = {
    /**
     * repository-relative path of the article whose front matter names the file
     */
    document: string;
    /**
     * `listen.audio` as written
     */
    source: string;
};
/**
 * One audio file as the build input lists it (`listen.audio`).
 */
export type AudioFile = {
    /**
     * repository-relative path
     */
    sourcePath: string;
    /**
     * the format, from the file's bytes
     */
    mediaType: "audio/mpeg" | "audio/mp4";
    /**
     * the file's size in bytes
     */
    bytes: number;
    /**
     * `sha256:` plus 64 lowercase hexadecimal characters
     */
    sha256: string;
};
export type Finding = import("../types.js").PublishActionFinding;
export type Problem = {
    reason: string;
    explanation: string;
};
export type OrderedReference = {
    order: number;
    reference: MediaReference;
};
export type OrderedFinding = {
    order: number;
    finding: Finding;
};
/**
 * What a `file` block of a document body names.
 */
export type FileReference = {
    /**
     * repository-relative path of the document whose body holds the block
     */
    document: string;
    /**
     * the block's link as written (entities decoded)
     */
    source: string;
};
/**
 * One PDF as the build input lists it (a `content[].media[]` entry).
 */
export type PdfFile = {
    /**
     * repository-relative path
     */
    path: string;
    /**
     * `sha256:` plus 64 lowercase hexadecimal characters
     */
    sourceDigest: string;
    /**
     * always `application/pdf`
     */
    mediaType: "application/pdf";
    /**
     * the file's size in bytes
     */
    byteLength: number;
};
export type MediaLimits = {
    /**
     * largest admitted source image, in bytes
     */
    maxSourceBytes: number;
    /**
     * most distinct image files one publication may reference
     */
    maxDistinctImages: number;
    /**
     * most source bytes all referenced images may add up to
     */
    maxTotalBytes: number;
    /**
     * most distinct body images one document's `media[]` may list
     */
    maxImagesPerDocument: number;
    /**
     * largest image a document's `media[]` may list, in bytes
     */
    maxBodyImageBytes: number;
};
export type AudioLimits = {
    /**
     * largest admitted audio file, in bytes
     */
    maxFileBytes: number;
    /**
     * most bytes all the audio files one publication refers to may add up to
     */
    maxTotalBytes: number;
};
export type FileLimits = {
    /**
     * largest admitted PDF, in bytes
     */
    maxFileBytes: number;
    /**
     * most entries one document's `media[]` may hold, images and PDFs together
     */
    maxEntriesPerDocument: number;
};
