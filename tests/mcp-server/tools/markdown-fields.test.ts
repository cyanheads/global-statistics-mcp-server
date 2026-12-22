/**
 * @fileoverview Tests that values rendered for `content[]` read back exactly as they are.
 * @module tests/mcp-server/tools/markdown-fields.test
 */

import { describe, expect, it } from 'vitest';
import { code, codeList, labeled } from '@/mcp-server/tools/markdown-fields.js';
import { readText } from '../../helpers/markdown-reader.js';

/** The value of a `**Label:** value` line, as a reader sees it. */
const shown = (line: string | undefined) => readText((line ?? '').replace(/^\*\*Value:\*\* /, ''));

describe('a labeled value', () => {
  it('is one line, and none when there is no value', () => {
    expect(labeled('Title', 'Life expectancy')).toEqual(['**Title:** Life expectancy']);
    expect(labeled('Title', undefined)).toEqual([]);
  });

  it.each([
    [0, '0'],
    [false, 'false'],
    [73.1694, '73.1694'],
  ])('shows %s, which is a value', (value, text) => {
    expect(labeled('Value', value)).toEqual([`**Value:** ${text}`]);
  });

  it.each([
    'A *bold* claim, _twice_',
    '[text](https://example.com) and ![image](x)',
    '`code` with <b>HTML</b> & entities &lt;',
    '# Heading\n- item\n1. one',
    'a | b \\ c ~~d~~',
    'total_generation__twh',
  ])('reads back as written: %j', (value) => {
    const [line] = labeled('Value', value);
    expect(shown(line)).toBe(value);
  });

  it('opens no Markdown of its own', () => {
    const [line] = labeled('Value', '*a* [b](c) `d` <e>');
    // Each mark that would start something has a backslash before it.
    expect(line).not.toMatch(/(?<!\\)[[`<]/);
    expect(line?.replace('**Value:**', '')).not.toMatch(/(?<!\\)\*/);
  });

  it('is rendered another way when told how', () => {
    expect(labeled('Path', 'a_b', code)).toEqual(['**Path:** `a_b`']);
    expect(labeled('Path', undefined, code)).toEqual([]);
  });
});

describe('a code literal', () => {
  it.each(['electricity-mix?source=solar&metric=a_b', 'a`b', '`a`', 'a *b*'])(
    'keeps every character of %s',
    (value) => {
      expect(readText(code(value))).toBe(value);
    },
  );

  it('keeps names that contain commas apart in a list', () => {
    expect(codeList(['France', 'Less developed regions, excluding China'])).toBe(
      '`France`, `Less developed regions, excluding China`',
    );
    expect(codeList([])).toBe('none');
  });
});
