/**
 * @fileoverview Renders an error the way a tool that throws it answers a caller.
 * @module tests/helpers/error-result
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';

/** What the caller of a failed tool gets: `content[]` as text, and the structured error. */
export interface ErrorResult {
  readonly error: { code: number; data?: Record<string, unknown>; message: string };
  readonly text: string;
}

/** Throws the error from a tool and returns both surfaces of the result. */
export async function errorResult(error: McpError): Promise<ErrorResult> {
  const probe = tool('error_probe', {
    description: 'Throws the error under test.',
    input: z.object({}),
    output: z.object({}),
    handler() {
      throw error;
    },
  });
  const { content, structuredContent } = await runToolContract(probe, {});
  return {
    ...(structuredContent as Pick<ErrorResult, 'error'>),
    text: content.map((block) => (block.type === 'text' ? block.text : '')).join('\n'),
  };
}
