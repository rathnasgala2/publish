/**
 * The managed build resolves the renderer the way `scripts/sandbox-build.sh`
 * sets it up: `WORKSPACE_ROOT` is `<toolchain>/node_modules/@rathnasgala2`, so
 * the template is the one installed at the ROOT of the toolchain's tree and it
 * validates with the schemas copy hoisted beside it. The ordinary end-to-end
 * test resolves the template from the sibling checkout instead, whose own
 * `node_modules` hid a stale root schemas copy (production run 47616082252:
 * `REQUEST_FIELD_UNKNOWN` at `/authors/0/formerNames`).
 *
 * This runs the end-to-end build whose author carries `formerNames` (and which
 * asserts the old author address is emitted as a redirect) a second time, in a
 * child process, under that production resolution.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRODUCTION_WORKSPACE_ROOT = path.join(ROOT, 'node_modules/@rathnasgala2');
const ACTION = path.join(ROOT, 'packages/publish-action');

/**
 * @param {string[]} args node arguments
 * @returns {import('node:child_process').SpawnSyncReturns<string>} the result
 */
function node(args) {
  // NODE_TEST_CONTEXT would make a nested `node --test` skip its files.
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, args, {
    cwd: ACTION,
    encoding: 'utf8',
    env: { ...environment, WORKSPACE_ROOT: PRODUCTION_WORKSPACE_ROOT },
  });
}

test('under the production module resolution the renderer is the root-installed template', () => {
  const result = node([
    '--input-type=module',
    '-e',
    "const { TEMPLATE_ROOT } = await import('./src/template-bridge.js'); console.log(TEMPLATE_ROOT);",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout.trim(),
    path.join(PRODUCTION_WORKSPACE_ROOT, 'template'),
  );
});

test('a renamed author builds and the old address redirects under the production module resolution', () => {
  const result = node([
    '--test',
    '--test-name-pattern=listing pageSize, aiRights',
    'test/e2e-npx-and-action.test.js',
  ]);
  assert.equal(result.status, 0, result.stdout.slice(-1500) + result.stderr);
  const output = result.stdout + result.stderr;
  assert.match(output, /^ℹ pass 1$/mu);
  assert.match(output, /^ℹ fail 0$/mu);
});
