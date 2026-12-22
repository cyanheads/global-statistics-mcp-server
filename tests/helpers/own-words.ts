/**
 * @fileoverview Checks that an error a caller sees was written by this server.
 * @module tests/helpers/own-words
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { expect } from 'vitest';

/**
 * Nothing of the runtime's or the upstream's own text may reach a caller. A test puts the word
 * `secret` in whatever the upstream sends.
 */
export function expectOwnWords(error: McpError): void {
  expect(`${error.message} ${JSON.stringify(error.data ?? {})}`).not.toMatch(
    /[Ff]etch|ECONN|terminated|secret|Zod|JSON|Unexpected|\.[jt]s\b|failed after/,
  );
}
