/**
 * @fileoverview Tests for the one notice a result carries.
 * @module tests/mcp-server/tools/notice.test
 */

import { createMockContext, getEnrichment } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { noticeTrailer, setNotice } from '@/mcp-server/tools/notice.js';
import { readText } from '../../helpers/markdown-reader.js';

function noticeOf(sentences: readonly (string | undefined)[]): unknown {
  const ctx = createMockContext();
  setNotice(ctx, sentences);
  return getEnrichment(ctx).notice;
}

describe('a notice', () => {
  it('holds every sentence given, in order', () => {
    expect(noticeOf(['One.', undefined, 'Two.', 'Three.'])).toBe('One. Two. Three.');
  });

  it.each([[[]], [[undefined, undefined]]])('is absent for %j', (sentences) => {
    expect(noticeOf(sentences)).toBeUndefined();
  });

  it('is stored as written and escaped only where it is shown', () => {
    const quoted = 'No chart in topic *Energy* [now] matched.\nCall again.';
    expect(noticeOf([quoted])).toBe(quoted);

    const shown = noticeTrailer.render(quoted);
    for (const line of shown.split('\n')) expect(line).toMatch(/^> /);
    expect(readText(shown.replace(/^> /gm, ''))).toBe(quoted);
    expect(shown).not.toMatch(/(?<!\\)[*[]/);
  });
});
