/**
 * The standalone workflow's step summary: it reads the build's result line
 * from the sandbox's stdout and lists only the standalone findings.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  findResultEnvelope,
  renderStandaloneSummary,
} from '../scripts/workflow/standalone-summary.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/workflow/standalone-summary.mjs');

/**
 * @param {unknown[]} findings the findings of the result
 * @returns {string} one result line as the CLI prints it
 */
function resultLine(findings) {
  return JSON.stringify({
    schemaId: 'urn:gala:publish-action:result:1',
    command: 'build',
    resultCode: 'SUCCESS',
    exitCode: 0,
    findings,
  });
}

const COMMENTS = {
  code: 'STANDALONE_COMMENTS_OFF',
  severity: 'WARNING',
  detail:
    'Comments are turned off: they need Galascribe, and this site now builds without it.',
};

test('findResultEnvelope: takes the last result line among other output', () => {
  const text = [
    'docker noise',
    '{"not":"the result"}',
    resultLine([]),
    '{broken',
    resultLine([COMMENTS]),
    '',
  ].join('\n');
  assert.deepEqual(findResultEnvelope(text)?.findings, [COMMENTS]);
  assert.equal(findResultEnvelope('nothing here\n'), null);
  assert.equal(findResultEnvelope(''), null);
});

test('renderStandaloneSummary: lists the standalone findings and no others', () => {
  const summary = renderStandaloneSummary(
    `${resultLine([
      {
        code: 'SHARING_DEFAULTS_UNAVAILABLE',
        severity: 'WARNING',
        detail: 'x',
      },
      COMMENTS,
    ])}\n`,
  );
  assert.match(summary, /^## What this site no longer has/u);
  assert.ok(summary.includes(`- ${COMMENTS.detail}`));
  assert.ok(!summary.includes('SHARING'));
  assert.ok(!summary.includes('x\n'));
});

test('renderStandaloneSummary: says so when nothing was switched off or the result is unreadable', () => {
  assert.match(
    renderStandaloneSummary(`${resultLine([])}\n`),
    /Nothing: no feature that needs Galascribe/u,
  );
  assert.match(
    renderStandaloneSummary('no result line'),
    /result could not be read/u,
  );
});

test('renderStandaloneSummary: a failed build never reads as "nothing was turned on"', () => {
  const failed = JSON.stringify({
    schemaId: 'urn:gala:publish-action:result:1',
    command: 'build',
    resultCode: 'UNSAFE_INPUT',
    exitCode: 5,
    findings: [],
  });
  const summary = renderStandaloneSummary(`${failed}\n`);
  assert.match(summary, /did not finish, so nothing was deployed/u);
  assert.ok(!summary.includes('Nothing: no feature'));
});

test('the script reads --result and prints the summary; a missing file still exits 0', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gala-standalone-summary-'));
  try {
    const file = path.join(dir, 'result.log');
    writeFileSync(file, `noise\n${resultLine([COMMENTS])}\n`);
    const ok = spawnSync(process.execPath, [SCRIPT, '--result', file], {
      encoding: 'utf8',
    });
    assert.equal(ok.status, 0);
    assert.ok(ok.stdout.includes(`- ${COMMENTS.detail}`));

    const missing = spawnSync(
      process.execPath,
      [SCRIPT, '--result', path.join(dir, 'absent.log')],
      { encoding: 'utf8' },
    );
    assert.equal(missing.status, 0);
    assert.match(missing.stdout, /result could not be read/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
