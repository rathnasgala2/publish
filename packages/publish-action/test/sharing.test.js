/**
 * Unit coverage for `normalize/sharing.js` with an injected fetch.
 *
 * @module
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  SHARING_MAX_BYTES,
  SHARING_NETWORKS,
  fetchSharingList,
  parseSharingDocument,
  resolveSharing,
} from '../src/normalize/sharing.js';

const CATALOGUE = {
  networks: ['copy-link', 'x', 'threads', 'reddit', 'email'],
  defaults: ['copy-link', 'x', 'threads'],
  reddit: { community: 'Galascribe' },
  x: { via: 'galascribe' },
};

/**
 * @param {unknown} body JSON body
 * @returns {{ok: true, status: 200, headers: Headers, text: () => Promise<string>}} a JSON response
 */
function jsonResponse(body) {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}

/**
 * @param {unknown} body JSON body
 * @returns {typeof fetch} a fetch returning it
 */
function okFetch(body) {
  return /** @type {any} */ (async () => jsonResponse(body));
}

test('site targets are intersected with the catalogue, order kept', async () => {
  /** @type {any[]} */
  const warnings = [];
  const result = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: ['email', 'bluesky', 'x', 'copy-link'],
    warnings,
    fetchImpl: okFetch(CATALOGUE),
  });
  assert.deepEqual(result.targets, ['email', 'x', 'copy-link']);
  assert.deepEqual(warnings, []);
});

test('a site without the member gets the defaults', async () => {
  const result = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: undefined,
    warnings: [],
    fetchImpl: okFetch(CATALOGUE),
  });
  assert.deepEqual(result.targets, ['copy-link', 'x', 'threads']);
});

test('reddit and x are copied when non-empty, omitted when empty', async () => {
  const full = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: undefined,
    warnings: [],
    fetchImpl: okFetch(CATALOGUE),
  });
  assert.deepEqual(full.reddit, { community: 'Galascribe' });
  assert.deepEqual(full.x, { via: 'galascribe' });
  const empty = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: undefined,
    warnings: [],
    fetchImpl: okFetch({
      ...CATALOGUE,
      reddit: { community: '' },
      x: { via: '' },
    }),
  });
  assert.equal('reddit' in empty, false);
  assert.equal('x' in empty, false);
});

test('request uses the public path, Accept header and one retry', async () => {
  /** @type {any[]} */
  const calls = [];
  /** @type {any} */
  const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ init) => {
    calls.push({ url, accept: init.headers.Accept });
    if (calls.length === 1) {
      throw new Error('boom');
    }
    return jsonResponse(CATALOGUE);
  };
  /** @type {any[]} */
  const warnings = [];
  const result = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: undefined,
    warnings,
    fetchImpl,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.test/v2/public/sharing');
  assert.equal(calls[0].accept, 'application/json');
  assert.deepEqual(result.targets, CATALOGUE.defaults);
  assert.deepEqual(warnings, []);
});

test('fetch failure keeps site targets and raises the warning', async () => {
  /** @type {any[]} */
  const warnings = [];
  /** @type {any} */
  const fetchImpl = async () => ({ ok: false, status: 503 });
  const result = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: ['x', 'bluesky'],
    warnings,
    fetchImpl,
  });
  assert.deepEqual(result, { targets: ['x', 'bluesky'] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, 'SHARING_DEFAULTS_UNAVAILABLE');
  assert.equal(warnings[0].severity, 'WARNING');
});

test('fetch failure without site targets falls back to copy-link', async () => {
  /** @type {any[]} */
  const warnings = [];
  const result = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: undefined,
    warnings,
    fetchImpl: /** @type {any} */ (
      async () => {
        throw new Error('offline');
      }
    ),
  });
  assert.deepEqual(result, { targets: ['copy-link'] });
  assert.equal(warnings[0].code, 'SHARING_DEFAULTS_UNAVAILABLE');
});

test('a malformed document is a failure, not retried', async () => {
  let calls = 0;
  /** @type {any[]} */
  const warnings = [];
  /** @type {any} */
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse({ networks: 'x' });
  };
  const result = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: ['x'],
    warnings,
    fetchImpl,
  });
  assert.equal(calls, 1);
  assert.deepEqual(result.targets, ['x']);
  assert.equal(warnings.length, 1);
});

test('a hanging fetch is aborted at the timeout, twice, then falls back', async () => {
  let calls = 0;
  /** @type {any[]} */
  const warnings = [];
  /** @type {any} */
  const fetchImpl = (/** @type {any} */ _url, /** @type {any} */ init) =>
    new Promise((_resolve, reject) => {
      calls += 1;
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  const result = await resolveSharing({
    apiOrigin: 'https://api.test',
    siteTargets: undefined,
    warnings,
    fetchImpl,
    timeoutMs: 10,
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.targets, ['copy-link']);
  assert.equal(warnings[0].code, 'SHARING_DEFAULTS_UNAVAILABLE');
});

test('parseSharingDocument rejects wrong shapes', () => {
  assert.equal(parseSharingDocument(null), null);
  assert.equal(parseSharingDocument([]), null);
  assert.equal(parseSharingDocument({ networks: [], defaults: [1] }), null);
  assert.equal(
    parseSharingDocument({ networks: [], defaults: [], reddit: 'x' }),
    null,
  );
  assert.equal(
    parseSharingDocument({
      networks: [],
      defaults: [],
      reddit: { community: 1 },
    }),
    null,
  );
  assert.equal(
    parseSharingDocument({ networks: [], defaults: [], x: { via: 1 } }),
    null,
  );
  assert.equal(
    parseSharingDocument({ networks: [], defaults: [], x: null }),
    null,
  );
  assert.ok(parseSharingDocument({ networks: [], defaults: [] }));
});

test('the known network list includes threads', () => {
  assert.ok(SHARING_NETWORKS.includes('threads'));
  assert.equal(SHARING_NETWORKS.length, 12);
});

/**
 * Write `content` to a fresh sharing file and run `body` with its path.
 *
 * @param {string | undefined} content the file's bytes, or `undefined` for no file
 * @param {(file: string) => Promise<void>} body the test body
 * @returns {Promise<void>} resolves once `body` has run and the directory is removed
 */
async function withSharingFile(content, body) {
  const dir = await mkdtemp(path.join(tmpdir(), 'gala-sharing-'));
  try {
    const file = path.join(dir, 'sharing.json');
    if (content !== undefined) {
      await writeFile(file, content);
    }
    await body(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A fetch that fails the test when called: the handed-over file mode never uses the network. */
const NO_NETWORK = /** @type {typeof fetch} */ (
  async () => {
    throw new Error('the network must not be used');
  }
);

test('a handed-over file is used and the network is never called', async () => {
  await withSharingFile(JSON.stringify(CATALOGUE), async (sharingFile) => {
    /** @type {any[]} */
    const warnings = [];
    const result = await resolveSharing({
      apiOrigin: 'https://api.test',
      siteTargets: undefined,
      warnings,
      fetchImpl: NO_NETWORK,
      sharingFile,
    });
    assert.deepEqual(result, {
      targets: ['copy-link', 'x', 'threads'],
      reddit: { community: 'Galascribe' },
      x: { via: 'galascribe' },
    });
    assert.deepEqual(warnings, []);
  });
});

test('an absent handed-over file falls back with a truthful warning, without the network', async () => {
  await withSharingFile(undefined, async (sharingFile) => {
    /** @type {any[]} */
    const warnings = [];
    const result = await resolveSharing({
      apiOrigin: 'https://api.test',
      siteTargets: ['x'],
      warnings,
      fetchImpl: NO_NETWORK,
      sharingFile,
    });
    assert.deepEqual(result, { targets: ['x'] });
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].code, 'SHARING_DEFAULTS_UNAVAILABLE');
    assert.match(warnings[0].detail, /not fetched before the build/u);
  });
});

test('an invalid or oversized handed-over file falls back with the warning', async () => {
  const bad = [
    'not json',
    JSON.stringify({ networks: 'x' }),
    JSON.stringify({
      ...CATALOGUE,
      padding: 'x'.repeat(SHARING_MAX_BYTES),
    }),
  ];
  for (const content of bad) {
    await withSharingFile(content, async (sharingFile) => {
      /** @type {any[]} */
      const warnings = [];
      const result = await resolveSharing({
        apiOrigin: 'https://api.test',
        siteTargets: undefined,
        warnings,
        fetchImpl: NO_NETWORK,
        sharingFile,
      });
      assert.deepEqual(result, { targets: ['copy-link'] });
      assert.equal(warnings[0]?.code, 'SHARING_DEFAULTS_UNAVAILABLE');
      assert.match(warnings[0].detail, /not fetched before the build/u);
    });
  }
});

test('fetchSharingList refuses a non-JSON content type, an oversized body and a bad shape', async () => {
  const url = 'https://api.test/v2/public/sharing';
  const html = /** @type {any} */ (
    async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => JSON.stringify(CATALOGUE),
    })
  );
  const huge = /** @type {any} */ (
    async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => ' '.repeat(SHARING_MAX_BYTES + 1),
    })
  );
  assert.equal(
    (await fetchSharingList({ url, fetchImpl: html })).document,
    null,
  );
  assert.equal(
    (await fetchSharingList({ url, fetchImpl: huge })).document,
    null,
  );
  assert.equal(
    (await fetchSharingList({ url, fetchImpl: okFetch({ networks: 1 }) }))
      .document,
    null,
  );
  const good = await fetchSharingList({ url, fetchImpl: okFetch(CATALOGUE) });
  assert.deepEqual(good.document?.networks, CATALOGUE.networks);
});
