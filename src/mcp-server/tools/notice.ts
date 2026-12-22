/**
 * @fileoverview The `notice` a result carries. It is stored as plain text and escaped only in
 * `content[]`, since it can quote what the caller or the upstream wrote.
 * @module mcp-server/tools/notice
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';

/**
 * Writes every given sentence as one notice. Call it once per result: the framework keeps only the
 * last notice written.
 */
export function setNotice(
  ctx: Pick<Context, 'enrich'>,
  sentences: readonly (string | undefined)[],
): void {
  const notice = sentences.filter((sentence) => sentence !== undefined).join(' ');
  if (notice) ctx.enrich.notice(notice);
}

/** The `enrichmentTrailer` entry for `notice`: a block quote, as the framework's own is. */
export const noticeTrailer = {
  render: (notice: string | undefined): string =>
    `> ${escapeMarkdownInline(notice ?? '').replaceAll('\n', '\n> ')}`,
};
