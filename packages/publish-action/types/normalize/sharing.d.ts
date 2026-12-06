/**
 * Validate the public sharing document's shape.
 *
 * @param {unknown} doc parsed JSON
 * @returns {{networks: string[], defaults: string[], reddit?: {community: string}, x?: {via: string}} | null}
 *   the document, or `null` when the shape is wrong
 */
export function parseSharingDocument(doc: unknown): {
    networks: string[];
    defaults: string[];
    reddit?: {
        community: string;
    };
    x?: {
        via: string;
    };
} | null;
/**
 * Fetch and validate the platform sharing document: up to two tries, each
 * with the timeout; the same shape validator as `resolveSharing`.
 *
 * @param {object} options options
 * @param {string} options.url the document URL
 * @param {typeof fetch} [options.fetchImpl] injected fetch
 * @param {number} [options.timeoutMs] per-attempt timeout
 * @returns {Promise<{document: NonNullable<ReturnType<typeof parseSharingDocument>> | null, failure: string}>}
 *   the validated document, or `null` with what went wrong
 */
export function fetchSharingList({ url, fetchImpl, timeoutMs, }: {
    url: string;
    fetchImpl?: typeof fetch | undefined;
    timeoutMs?: number | undefined;
}): Promise<{
    document: NonNullable<ReturnType<typeof parseSharingDocument>> | null;
    failure: string;
}>;
/**
 * Read the handed-over sharing document: a regular file of at most
 * {@link SHARING_MAX_BYTES}, JSON only, validated by `parseSharingDocument`.
 * The file is data; nothing in it is executed.
 *
 * @param {string} file absolute path of the handed-over file
 * @returns {Promise<{document: NonNullable<ReturnType<typeof parseSharingDocument>> | null, failure: string}>}
 *   the validated document, or `null` with what went wrong
 */
export function readSharingFile(file: string): Promise<{
    document: NonNullable<ReturnType<typeof parseSharingDocument>> | null;
    failure: string;
}>;
/**
 * Resolve the build input's `sharing` member.
 *
 * @param {object} options options
 * @param {string} options.apiOrigin API origin (the interactions module's, or the default)
 * @param {readonly string[] | undefined} options.siteTargets `publication.sharing.targets`, when the site has the member
 * @param {import('../types.js').PublishActionFinding[]} options.warnings receives the non-blocking finding
 * @param {typeof fetch} [options.fetchImpl] injected fetch
 * @param {number} [options.timeoutMs] per-attempt timeout
 * @param {string} [options.sharingFile] the handed-over document; when given, the network is never used
 * @returns {Promise<{targets: string[], reddit?: {community: string}, x?: {via: string}}>} the resolved member
 */
export function resolveSharing({ apiOrigin, siteTargets, warnings, fetchImpl, timeoutMs, sharingFile, }: {
    apiOrigin: string;
    siteTargets: readonly string[] | undefined;
    warnings: import("../types.js").PublishActionFinding[];
    fetchImpl?: typeof fetch | undefined;
    timeoutMs?: number | undefined;
    sharingFile?: string | undefined;
}): Promise<{
    targets: string[];
    reddit?: {
        community: string;
    };
    x?: {
        via: string;
    };
}>;
/** Every share target the toolchain knows, in display order. */
export const SHARING_NETWORKS: readonly string[];
export const SHARING_TIMEOUT_MS: 5000;
/** The largest sharing document read, from the network or from a file. */
export const SHARING_MAX_BYTES: 65536;
/** The environment variable that names the handed-over sharing document. */
export const SHARING_FILE_ENV: "GALA_SHARING_LIST_FILE";
