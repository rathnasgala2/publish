/**
 * Fetch the platform's public sharing list in the networked part of the build
 * job and hand it to the network-less sandbox as a read-only file.
 *
 * The sandboxed build (`--network none`) cannot reach the API, so
 * `resolveSharing` reads the file this step leaves in `--out-dir` (the
 * sandbox mounts that directory read-only at `/gala/sharing`). The fetch is
 * the same bounded one `resolveSharing` makes without a file: two tries, the
 * timeout, a JSON content type, a size cap and the same shape validator. On
 * any failure nothing is written and this step still succeeds: the build then
 * falls back with a warning that says the list was not fetched before it.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { resolveInteractionsOrigin } from '../../packages/publish-action/src/normalize/repository-intake.js';
import { fetchSharingList } from '../../packages/publish-action/src/normalize/sharing.js';
import { parseOptions, requireOption } from './carrier.mjs';
import { runIfMain } from '../run-if-main.mjs';

/** The file name the sandbox build reads. */
export const SHARING_FILE_NAME = 'sharing.json';

/**
 * @param {object} options options
 * @param {string} options.apiOrigin the Gala API origin
 * @param {string} options.outDir the handover directory (created)
 * @param {typeof fetch} [options.fetchImpl] injected fetch
 * @param {number} [options.timeoutMs] per-attempt timeout
 * @returns {Promise<{written: boolean, failure: string}>} whether the file was written
 */
export async function fetchSharingHandover({
  apiOrigin,
  outDir,
  fetchImpl,
  timeoutMs,
}) {
  await mkdir(outDir, { recursive: true, mode: 0o755 });
  const { document, failure } = await fetchSharingList({
    url: `${apiOrigin}/v2/public/sharing`,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  if (document === null) {
    return { written: false, failure };
  }
  await writeFile(
    path.join(outDir, SHARING_FILE_NAME),
    `${JSON.stringify(document)}\n`,
    { mode: 0o644 },
  );
  return { written: true, failure: '' };
}

/**
 * @returns {Promise<void>} resolves once the step has run; never fails the job
 */
async function main() {
  const options = parseOptions(process.argv.slice(2));
  const outDir = requireOption(options, 'out-dir');
  const apiOrigin = resolveInteractionsOrigin(
    '--api-origin',
    requireOption(options, 'api-origin'),
    'https://api.galascribe.com',
  );
  const { written, failure } = await fetchSharingHandover({
    apiOrigin,
    outDir,
  });
  process.stdout.write(
    written
      ? `sharing list fetched into ${outDir}\n`
      : `::warning::The platform sharing list was not fetched before the build (${failure}); the build keeps the site's own share targets or copy-link.\n`,
  );
}

await runIfMain(import.meta.url, main);
