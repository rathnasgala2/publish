/**
 * The renderer the managed build runs is the template installed in the
 * toolchain's own `node_modules`, and it validates the build input with the
 * schemas copy it resolves from the ROOT of that tree (a peer dependency). The
 * workspace packages may nest their own exact copy, but the hoisted root copy is
 * what the sandbox sees: if it lags, a member the intake emits (an author's
 * `formerNames`, schemas 3.61.0) is rejected as `REQUEST_FIELD_UNKNOWN`
 * (production run 47616082252).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { EXPECTED_SPECIFIER } from '../scripts/schema-pins.mjs';

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));

test('the hoisted root schemas copy the installed template resolves equals the pin', () => {
  assert.equal(
    lock.packages['node_modules/@rathnasgala2/schemas'].version,
    EXPECTED_SPECIFIER,
  );
});

test('the root-resolved schemas copy declares formerNames on a normalized author', () => {
  const schema = JSON.parse(
    readFileSync(
      'node_modules/@rathnasgala2/schemas/schemas/build-input.schema.json',
      'utf8',
    ),
  );
  assert.ok('formerNames' in schema.$defs.authorNormalized.properties);
});
