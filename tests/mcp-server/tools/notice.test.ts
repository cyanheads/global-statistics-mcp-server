/**
 * @fileoverview Tests for the one notice a result carries.
 * @module tests/mcp-server/tools/notice.test
 */

import { createMockContext, getEnrichment } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import {
  joinNotices,
  literal,
  literalList,
  type NoticeInput,
  notice,
  noticeTrailer,
  setNotice,
} from '@/mcp-server/tools/notice.js';
import { readText } from '../../helpers/markdown-reader.js';
import { renderNotice } from '../../helpers/render-notice.js';

function noticeOf(sentences: readonly NoticeInput[]): unknown {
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

  it('renders literal identifiers in code spans while keeping plain text in structuredContent', () => {
    const built = notice`No change for projections unless named: ${literalList(['population_projection__projected', 'value__metric_a'])} (see ${literal('_300')}).`;
    const { plain, shown } = renderNotice('101 rows match.', built);

    expect(plain).toBe(
      '101 rows match. No change for projections unless named: population_projection__projected, value__metric_a (see _300).',
    );
    expect(shown).toContain('`population_projection__projected`, `value__metric_a`');
    expect(shown).toContain('(see `_300`)');
    expect(shown).not.toContain('\\_');
  });

  it('round-trips special characters, backticks, newlines, and prose escaping around literals', () => {
    const tricky = notice`Topic *Energy* [now] has ${literal('a`b__c')} and ${literal('line1\nline2')} and ${literal('')}.`;
    const { shown } = renderNotice(tricky);

    expect(shown).toContain('``a`b__c``');
    expect(shown).toContain('\\*Energy\\*');
  });

  it('falls back to plain escaping when noticeTrailer.render is called directly', () => {
    const raw = 'Unregistered notice with population_projection__projected and *stars*.';
    const shown = noticeTrailer.render(raw);
    expect(shown).toContain('\\_\\_');
    expect(readText(shown.replace(/^> /gm, ''))).toBe(raw);
  });

  it('bounds the rendered-notice cache without dropping recent notices', () => {
    const ctx = createMockContext();
    const first = notice`Item ${literal('col__0')}.`;
    setNotice(ctx, [first]);
    for (let i = 1; i <= 140; i++) {
      setNotice(ctx, [notice`Item ${literal(`col__${i}`)}.`]);
    }
    const latest = noticeTrailer.render('Item col__140.');
    expect(latest).toContain('`col__140`');
    // Oldest entry was evicted and falls back cleanly to plain escaping
    const evicted = noticeTrailer.render('Item col__0.');
    expect(evicted).toContain('col\\_\\_0');
    expect(readText(evicted.replace(/^> /gm, ''))).toBe('Item col__0.');
    expect(joinNotices([undefined, ''])).toBeUndefined();
  });
});
