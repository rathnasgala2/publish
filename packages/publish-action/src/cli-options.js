/**
 * Minimal `argv` parsing shared by every `npx` subcommand: no dependency,
 * no `bin` named `gala`, no CLI grammar beyond DEC-006's borrowed
 * subcommand semantics (S2 brief section 5).
 *
 * @module
 */

import path from 'node:path';

/** Flags that take no value (every other `--flag` takes the next token). */
const BOOLEAN_FLAGS = Object.freeze(['standalone']);

/**
 * @param {readonly string[]} argv arguments after the subcommand name
 * @param {string} cwd the process working directory
 * @returns {{
 *   repositoryDirectory: string,
 *   outputDirectory: string,
 *   workDirectory: string,
 *   includeDraftsAsUnlisted: boolean,
 *   standalone: boolean
 * }} the parsed, defaulted, absolute-path options
 */
export function parseCliOptions(argv, cwd) {
  /** @type {Record<string, string>} */
  const flags = {};
  let standalone = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token !== undefined && token.startsWith('--')) {
      const key = token.slice(2);
      if (BOOLEAN_FLAGS.includes(key)) {
        // A boolean flag takes no value: the next token is its own flag.
        standalone = true;
        continue;
      }
      const value = argv[index + 1];
      if (value !== undefined) {
        flags[key] = value;
      }
      index += 1;
    }
  }
  const repositoryDirectory = path.resolve(cwd, flags.repository ?? '.');
  const outputDirectory = path.resolve(
    cwd,
    flags.output ?? path.join(repositoryDirectory, '.gala', 'output'),
  );
  const workDirectory = path.resolve(
    cwd,
    flags.work ?? path.join(repositoryDirectory, '.gala', 'work'),
  );
  const contentMode = flags['content-mode'] ?? 'publish';
  if (contentMode !== 'candidate' && contentMode !== 'publish') {
    throw new TypeError(
      `CONTENT_MODE_INVALID: expected "candidate" or "publish", got ${JSON.stringify(contentMode)}`,
    );
  }
  if (standalone && contentMode === 'candidate') {
    throw new TypeError(
      'STANDALONE_CONTENT_MODE_INVALID: --standalone builds the published site only and cannot be combined with --content-mode candidate',
    );
  }
  return {
    repositoryDirectory,
    outputDirectory,
    workDirectory,
    includeDraftsAsUnlisted: contentMode === 'candidate',
    standalone,
  };
}
