/**
 * The networked step that hands the platform sharing list to the sandbox:
 * what it writes, what it refuses, and that a failed fetch never fails it.
 * The production gap this guards: the list used to be fetched inside the
 * network-less sandbox, where it could never succeed.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

import { SHARING_MAX_BYTES } from '../packages/publish-action/src/normalize/sharing.js';
import {
  SHARING_FILE_NAME,
  fetchSharingHandover,
} from '../scripts/workflow/fetch-sharing-list.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOGUE = {
  networks: ['copy-link', 'x', 'reddit', 'email'],
  defaults: ['copy-link', 'x', 'reddit'],
  reddit: { community: 'Galascribe' },
};

/**
 * @param {(handover: string) => Promise<void>} body the test body
 * @returns {Promise<void>} resolves once the directory is removed
 */
async function withDirectory(body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gala-sharing-handover-'));
  try {
    await body(path.join(dir, 'sharing'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * @param {string} contentType the response content type
 * @param {string} body the response body
 * @returns {typeof fetch} a fetch answering it
 */
function answering(contentType, body) {
  return /** @type {any} */ (
    async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': contentType }),
      text: async () => body,
    })
  );
}

test('a fetched document is written as the file the sandbox reads', async () => {
  await withDirectory(async (outDir) => {
    const result = await fetchSharingHandover({
      apiOrigin: 'https://api.test',
      outDir,
      fetchImpl: answering('application/json', JSON.stringify(CATALOGUE)),
    });
    assert.equal(result.written, true);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(outDir, SHARING_FILE_NAME), 'utf8')),
      CATALOGUE,
    );
  });
});

test('a failed, hostile or oversized response writes nothing', async () => {
  const cases = [
    answering('application/json', 'not json'),
    answering('text/html', JSON.stringify(CATALOGUE)),
    answering('application/json', JSON.stringify({ networks: 'x' })),
    answering('application/json', ' '.repeat(SHARING_MAX_BYTES + 1)),
    /** @type {any} */ (
      async () => {
        throw new Error('network down');
      }
    ),
  ];
  for (const fetchImpl of cases) {
    await withDirectory(async (outDir) => {
      const result = await fetchSharingHandover({
        apiOrigin: 'https://api.test',
        outDir,
        fetchImpl,
      });
      assert.equal(result.written, false);
      assert.equal(existsSync(path.join(outDir, SHARING_FILE_NAME)), false);
    });
  }
});

test('the step script exits 0 and writes nothing when the origin is unreachable', async () => {
  const server = createServer((_request, response) => {
    response.statusCode = 503;
    response.end();
  });
  await new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(undefined)),
  );
  try {
    const { port } = /** @type {import('node:net').AddressInfo} */ (
      server.address()
    );
    await withDirectory(async (outDir) => {
      const result = spawnSync(
        process.execPath,
        [
          'scripts/workflow/fetch-sharing-list.mjs',
          '--api-origin',
          `http://127.0.0.1:${port}`,
          '--out-dir',
          outDir,
        ],
        { cwd: ROOT, encoding: 'utf8' },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /not fetched before the build/u);
      assert.equal(existsSync(path.join(outDir, SHARING_FILE_NAME)), false);
    });
  } finally {
    server.close();
  }
});

test('the workflow fetches the list before the sandbox step and mounts it into it', () => {
  const workflow = YAML.parse(
    readFileSync(path.join(ROOT, '.github/workflows/publish-v2.yml'), 'utf8'),
  );
  const steps = workflow.jobs.build.steps;
  const names = steps.map((/** @type {any} */ step) => step.name);
  const fetchIndex = names.indexOf(
    'Fetch the platform sharing list for the sandbox',
  );
  const sandboxIndex = names.indexOf(
    'Run the Galascribe build in the isolated sandbox',
  );
  assert.ok(fetchIndex >= 0, 'the fetch step exists');
  assert.ok(fetchIndex < sandboxIndex, 'it runs before the sandbox step');
  assert.match(steps[fetchIndex].run, /fetch-sharing-list\.mjs/u);
  assert.match(
    steps[sandboxIndex].run,
    /--sharing-dir "\$\{RUNNER_TEMP\}\/sharing"/u,
  );
  assert.match(steps[sandboxIndex].run, /--sharing-dir/u);
  // The sandbox itself stays network-less.
  assert.match(
    readFileSync(path.join(ROOT, 'scripts/sandbox-build.sh'), 'utf8'),
    /--network none/u,
  );
});
