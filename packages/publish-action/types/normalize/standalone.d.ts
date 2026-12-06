/**
 * The findings for the Galascribe-dependent features a standalone build
 * switched off.
 *
 * @param {Record<string, any>} buildInput the normalized build input
 * @returns {import('../types.js').PublishActionFinding[]} one finding per
 *   feature that is on in the repository and off in the standalone site
 */
export function standaloneFindings(buildInput: Record<string, any>): import("../types.js").PublishActionFinding[];
