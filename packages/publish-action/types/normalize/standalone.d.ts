/**
 * Refuse a standalone build when the loaded template cannot build one.
 *
 * @param {boolean} supported whether the template exports
 *   `STANDALONE_RENDER_SUPPORTED === true`
 * @returns {void}
 */
export function assertStandaloneTemplate(supported: boolean): void;
/**
 * Refuse a standalone site that still carries a Galascribe reader script or
 * an API origin in a page.
 *
 * @param {string} outputDirectory the rendered output directory
 * @returns {Promise<void>} resolves when the output is clean
 */
export function assertStandaloneOutputClean(outputDirectory: string): Promise<void>;
/**
 * How many published documents carry a `poll` fenced block. Document bodies
 * in the normalized build input are rendered HTML in which the fence's
 * language is gone, so the authored source files are read again.
 *
 * @param {Record<string, any>} buildInput the normalized build input
 * @param {string} repositoryDirectory the repository root
 * @returns {Promise<number>} the number of documents with a poll
 */
export function countPollDocuments(buildInput: Record<string, any>, repositoryDirectory: string): Promise<number>;
/**
 * The findings for the Galascribe-dependent features a standalone build
 * switched off.
 *
 * @param {Record<string, any>} buildInput the normalized build input
 * @param {number} [pollDocuments] documents with a poll (see `countPollDocuments`)
 * @returns {import('../types.js').PublishActionFinding[]} one finding per
 *   feature that is on in the repository and off in the standalone site
 */
export function standaloneFindings(buildInput: Record<string, any>, pollDocuments?: number): import("../types.js").PublishActionFinding[];
/**
 * The refusal of a standalone build; carries its findings so the result
 * envelope reports them (see `findingsFromError`).
 */
export class StandaloneBuildError extends Error {
    /**
     * @param {string} message the plain-sentence message
     * @param {import('../types.js').PublishActionFinding[]} findings the findings
     */
    constructor(message: string, findings: import("../types.js").PublishActionFinding[]);
    findings: import("../types.js").PublishActionFinding[];
}
