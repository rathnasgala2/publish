/**
 * The standalone exit path: the reusable workflow a person who has left
 * Galascribe builds and deploys with, and the caller they copy. The contract
 * is that nothing in it contacts Galascribe and that the shape is minimal:
 * no permissions at the top, one read-only build job, one Pages deploy job,
 * every action pinned to a full commit SHA recorded in the pin ledger.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import YAML from 'yaml';

import { comparePins } from '../scripts/check-pins.mjs';
import { findUnpinnedActionReferences } from '../scripts/check-workflow-pins.mjs';

const WORKFLOW_PATH = '.github/workflows/standalone-v2.yml';
const CALLER_PATH = 'docs/standalone/standalone-publish.yml';
const WORKFLOW_SOURCE = readFileSync(WORKFLOW_PATH, 'utf8');
const CALLER_SOURCE = readFileSync(CALLER_PATH, 'utf8');
const WORKFLOW = YAML.parse(WORKFLOW_SOURCE);
const CALLER = YAML.parse(CALLER_SOURCE);
const LEDGER = JSON.parse(readFileSync('pins/ledger.json', 'utf8'));

test('standalone-v2: workflow_call only, one required toolchain input, no permissions at the top', () => {
  assert.deepEqual(Object.keys(WORKFLOW.on), ['workflow_call']);
  assert.deepEqual(Object.keys(WORKFLOW.on.workflow_call.inputs), [
    'publish_toolchain_ref',
  ]);
  const input = WORKFLOW.on.workflow_call.inputs.publish_toolchain_ref;
  assert.equal(input.required, true);
  assert.equal(input.type, 'string');
  assert.deepEqual(WORKFLOW.permissions, {});
  assert.equal(WORKFLOW.on.workflow_call.secrets, undefined);
});

test('standalone-v2: exactly build then deploy, with minimal permissions and a timeout each', () => {
  assert.deepEqual(Object.keys(WORKFLOW.jobs), ['build', 'deploy']);
  assert.deepEqual(WORKFLOW.jobs.build.permissions, { contents: 'read' });
  assert.deepEqual(WORKFLOW.jobs.deploy.permissions, {
    pages: 'write',
    'id-token': 'write',
  });
  assert.deepEqual(WORKFLOW.jobs.deploy.needs, ['build']);
  assert.equal(WORKFLOW.jobs.deploy.environment.name, 'github-pages');
  for (const job of Object.values(WORKFLOW.jobs)) {
    assert.equal(typeof job['timeout-minutes'], 'number');
  }
});

test('standalone-v2: concurrency never cancels a running deploy', () => {
  assert.equal(WORKFLOW.concurrency['cancel-in-progress'], false);
  assert.match(WORKFLOW.concurrency.group, /github\.repository/u);
});

test('standalone-v2: every action is pinned to a full commit SHA with a version comment and is in the ledger', () => {
  assert.deepEqual(
    findUnpinnedActionReferences(WORKFLOW_SOURCE, WORKFLOW_PATH),
    [],
  );
  for (const match of WORKFLOW_SOURCE.matchAll(
    /uses:\s*(\S+)@(\S+) # (\S+)/gu,
  )) {
    const entry = LEDGER.actions.find(
      (/** @type {{reference: string}} */ action) =>
        action.reference === match[1],
    );
    assert.ok(entry, `${match[1]} is not in the pin ledger`);
    assert.equal(entry.sha, match[2]);
    assert.ok(String(entry.version).startsWith(String(match[3])));
  }
  assert.equal(
    [...WORKFLOW_SOURCE.matchAll(/uses:/gu)].length,
    [...WORKFLOW_SOURCE.matchAll(/uses:\s*\S+@[0-9a-f]{40} # v/gu)].length,
  );
});

test('standalone-v2: nothing contacts Galascribe', () => {
  const nonComment = WORKFLOW_SOURCE.split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  for (const forbidden of [
    'GALA_API_ORIGIN',
    'GALA_APP_ORIGIN',
    'fetch-sharing-list',
    'authorize-v2',
    'report-v2',
    'galascribe.com',
    'secrets.',
    'attest',
  ]) {
    assert.ok(!nonComment.includes(forbidden), `mentions ${forbidden}`);
  }
  const reusable = Object.values(WORKFLOW.jobs).filter((job) => job.uses);
  assert.deepEqual(reusable, []);
});

test('standalone-v2: the build checks out source without credentials, installs the full toolchain and builds standalone in the sandbox', () => {
  const steps = WORKFLOW.jobs.build.steps;
  const checkouts = steps.filter((/** @type {any} */ step) =>
    String(step.uses).startsWith('actions/checkout@'),
  );
  assert.equal(checkouts.length, 2);
  for (const checkout of checkouts) {
    assert.equal(checkout.with['persist-credentials'], false);
  }
  assert.equal(checkouts[0].with.ref, '${{ github.sha }}');
  assert.equal(checkouts[0].with.path, 'source');
  assert.equal(checkouts[1].with.repository, 'rathnasgala2/publish');
  assert.equal(checkouts[1].with.ref, '${{ inputs.publish_toolchain_ref }}');
  assert.equal(checkouts[1].with.path, 'publish-toolchain');

  const install = steps.find((/** @type {any} */ step) =>
    String(step.run).includes('npm ci'),
  );
  assert.equal(install.run.trim(), 'npm ci --ignore-scripts');
  assert.equal(install['working-directory'], 'publish-toolchain');

  const build = steps.find((/** @type {any} */ step) =>
    String(step.run).includes('sandbox-build.sh'),
  );
  assert.match(
    build.run,
    /build --content-mode publish --standalone --repository \/gala\/source --output \/gala\/output\/artifact --work \/gala\/output\/work"/u,
  );
  assert.match(build.run, /--timeout-seconds 900/u);
  assert.match(build.run, /--memory 2g/u);
  assert.match(build.run, /--cpus 2/u);
  assert.ok(!build.run.includes('--sharing-dir'));
  assert.deepEqual(Object.keys(build.env), ['GALA_BUILD_EPOCH']);
});

test('standalone-v2: the build epoch is the run time in UTC, never the commit time', () => {
  const step = WORKFLOW.jobs.build.steps.find(
    (/** @type {any} */ candidate) => candidate.id === 'epoch',
  );
  assert.match(step.run, /date -u \+%Y-%m-%dT%H:%M:%S\.000Z/u);
  assert.doesNotMatch(step.run, /%ct|git /u);
  assert.match(step.name, /time/u);
});

test('standalone-v2: the summary is written from the build result and the artifact directory is uploaded as the Pages artifact', () => {
  const steps = WORKFLOW.jobs.build.steps;
  const summary = steps.find((/** @type {any} */ step) =>
    String(step.run).includes('standalone-summary.mjs'),
  );
  assert.match(summary.run, />> "\$\{GITHUB_STEP_SUMMARY\}"/u);
  const upload = steps.at(-1);
  assert.match(upload.uses, /^actions\/upload-pages-artifact@/u);
  assert.equal(upload.with.path, '${{ runner.temp }}/build-output/artifact');
  assert.match(
    WORKFLOW.jobs.deploy.steps[0].uses,
    /^actions\/deploy-pages@[0-9a-f]{40}$/u,
  );
});

test('the standalone caller: push to main, manual runs and a daily schedule, three permissions, one job pinning the workflow and toolchain to the same commit', () => {
  assert.deepEqual(Object.keys(CALLER.on), [
    'push',
    'workflow_dispatch',
    'schedule',
  ]);
  assert.deepEqual(CALLER.on.schedule, [{ cron: '17 3 * * *' }]);
  assert.deepEqual(CALLER.on.push.branches, ['main']);
  assert.deepEqual(CALLER.permissions, {
    contents: 'read',
    pages: 'write',
    'id-token': 'write',
  });
  const jobs = Object.values(CALLER.jobs);
  assert.equal(jobs.length, 1);
  const [job] = /** @type {any[]} */ (jobs);
  assert.match(
    job.uses,
    /^rathnasgala2\/publish\/\.github\/workflows\/standalone-v2\.yml@[0-9a-f]{40}$/u,
  );
  assert.deepEqual(Object.keys(job.with), ['publish_toolchain_ref']);
  assert.equal(job.with.publish_toolchain_ref, job.uses.split('@').at(-1));
  assert.equal(job.secrets, undefined);
  assert.match(CALLER_SOURCE, /canonicalBase/u);
});

test('the pin ledger agrees with the standalone files in both directions', () => {
  const yamlFiles = [
    { file: WORKFLOW_PATH, source: WORKFLOW_SOURCE },
    { file: CALLER_PATH, source: CALLER_SOURCE },
  ];
  const diagnostics = comparePins(LEDGER, yamlFiles, []).filter(
    (line) => line.startsWith(WORKFLOW_PATH) || line.startsWith(CALLER_PATH),
  );
  assert.deepEqual(diagnostics, []);
  const drifted = comparePins(
    LEDGER,
    [
      {
        file: CALLER_PATH,
        source: CALLER_SOURCE.replaceAll('79af5e6', 'bbbbbbb'),
      },
    ],
    [],
  ).filter((line) => line.startsWith(CALLER_PATH));
  assert.equal(drifted.length, 1);
  assert.match(drifted[0] ?? '', /the ledger records 79af5e6/u);
});
