/**
 * The standalone workflow's step summary: which Galascribe-dependent features
 * the build switched off, read from the build command's own result. The CLI
 * prints its closed result envelope as one JSON line on stdout; the workflow
 * keeps the sandbox's stdout in a file and this script finds that line in it.
 *
 * It prints Markdown to stdout (the workflow appends it to
 * `$GITHUB_STEP_SUMMARY`) and never fails the job: a result it cannot read is
 * reported in the summary, because the build step itself already decides
 * whether the build passed.
 *
 * Usage: standalone-summary.mjs --result FILE
 */

import { readFile } from 'node:fs/promises';

import { parseOptions, requireOption } from './carrier.mjs';
import { runIfMain } from '../run-if-main.mjs';

const RESULT_SCHEMA_ID = 'urn:gala:publish-action:result:1';
const FINDING_PREFIX = 'STANDALONE_';

/**
 * Find the build's result envelope in the sandbox's stdout: the last line that
 * is a JSON object carrying the result schema id.
 *
 * @param {string} text the captured stdout
 * @returns {{resultCode?: string, findings: {code: string, severity: string, detail: string}[]} | null}
 *   the envelope, or null when no line is one
 */
export function findResultEnvelope(text) {
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? '').trim();
    if (!line.startsWith('{')) {
      continue;
    }
    try {
      const value = JSON.parse(line);
      if (
        value !== null &&
        typeof value === 'object' &&
        value.schemaId === RESULT_SCHEMA_ID &&
        Array.isArray(value.findings)
      ) {
        return value;
      }
    } catch {
      // Not the envelope; keep looking upward.
    }
  }
  return null;
}

/**
 * @param {string} text the captured stdout of the build
 * @returns {string} the Markdown summary
 */
export function renderStandaloneSummary(text) {
  const heading = '## What this site no longer has\n\n';
  const envelope = findResultEnvelope(text);
  if (envelope === null) {
    return `${heading}The build's result could not be read, so this list is unavailable. The build log above shows what happened.\n`;
  }
  if (envelope.resultCode !== 'SUCCESS') {
    // A failed build switched nothing off: it built nothing. Saying "nothing
    // was turned on" here would be a false statement about the repository.
    return `${heading}The build did not finish, so nothing was deployed and this list is unavailable. The build log above shows what happened.\n`;
  }
  const items = envelope.findings.filter(
    (finding) =>
      typeof finding.code === 'string' &&
      finding.code.startsWith(FINDING_PREFIX),
  );
  if (items.length === 0) {
    return `${heading}Nothing: no feature that needs Galascribe was turned on in this repository.\n`;
  }
  const lines = items.map((finding) => `- ${finding.detail}`);
  return `${heading}This site builds and deploys without Galascribe. These features need it, so they are off:\n\n${lines.join('\n')}\n`;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const resultFile = requireOption(options, 'result');
  /** @type {string} */
  let text = '';
  try {
    text = await readFile(resultFile, 'utf8');
  } catch {
    // Reported by renderStandaloneSummary as an unreadable result.
  }
  process.stdout.write(renderStandaloneSummary(text));
}

await runIfMain(import.meta.url, main);
