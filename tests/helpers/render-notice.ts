/**
 * @fileoverview Renders a notice through `setNotice` and `noticeTrailer`, verifying exact CommonMark
 * round-trip back to `structuredContent.notice`.
 * @module tests/helpers/render-notice
 */

import { createMockContext, getEnrichment } from '@cyanheads/mcp-ts-core/testing';
import { expect } from 'vitest';
import { type NoticeInput, noticeTrailer, setNotice } from '@/mcp-server/tools/notice.js';
import { readText } from './markdown-reader.js';

/** Renders notice sentences to plain text and Markdown trailer, asserting round-trip parity. */
export function renderNotice(...sentences: readonly NoticeInput[]): {
  readonly plain: string;
  readonly shown: string;
} {
  const ctx = createMockContext();
  setNotice(ctx, sentences);
  const plain = getEnrichment(ctx).notice as string;
  const shown = noticeTrailer.render(plain);
  expect(readText(shown.replace(/^> /gm, ''))).toBe(plain);
  expect(shown).not.toContain('&#32;');
  return { plain, shown };
}
