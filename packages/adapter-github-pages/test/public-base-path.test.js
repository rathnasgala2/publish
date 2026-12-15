/**
 * A public base that carries a path (`https://example.com/blog/`, a proxy
 * layout) reads the generation marker at `<base>.well-known/gala-generation.json`.
 *
 * @module
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as adapter from '../src/index.js';
import { startFakePagesProvider } from './fake-pages-provider.js';

test('a public base with a path reads the marker under that path', async () => {
  const provider = await startFakePagesProvider({
    repository: 'galascribe-blog',
  });
  /** @type {string[]} */
  const publicUrls = [];
  const destination = {
    owner: provider.owner,
    repository: provider.repository,
    repositoryId: '9200',
    repositoryOwnerId: '99001',
    apiOrigin: provider.apiOrigin,
    publicBaseUrl: 'https://example.com/blog/',
    token: provider.token,
    publishCarrier: provider.publishCarrier,
    headSha: '1c14dcdff9501ef74b8b7a5897fba69c586fa76a',
    fetch: provider.fetch,
    publicFetch: /** @type {typeof globalThis.fetch} */ (
      (url) => {
        publicUrls.push(String(url));
        return Promise.resolve(new Response('', { status: 404 }));
      }
    ),
    sleep: () => Promise.resolve(),
  };
  try {
    const inspected = await adapter.inspectDestination(destination);
    assert.equal(inspected.currentGenerationId, null);
    assert.deepEqual(publicUrls, [
      'https://example.com/blog/.well-known/gala-generation.json',
    ]);
  } finally {
    await provider.stop();
  }
});
