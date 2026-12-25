/**
 * @fileoverview The `notice` a result carries. It is stored as plain text and escaped only in
 * `content[]`, since it can quote what the caller or the upstream wrote. Copy-back identifiers
 * wrapped with `literal()` or `literalList()` render as inline code spans in `content[]`.
 * @module mcp-server/tools/notice
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { parseConversionNotice } from '@/services/owid/chart-service.js';
import { code } from './markdown-fields.js';

/** A notice carrying both its plain `structuredContent` text and `content[]` Markdown. */
export interface Notice {
  readonly markdown: string;
  readonly plain: string;
}

/** A value interpolated into a `notice` template: plain text (escaped) or a pre-rendered `Notice`. */
export type NoticePart = Notice | number | string;

/** One notice sentence, plain text or rendered `Notice`. */
export type NoticeInput = Notice | string | undefined;

const MAX_RENDERED = 128;
const renderedByPlain = new Map<string, string>();

/** One copy-back identifier (column, dataset, table, view choice) rendered as an inline code span. */
export function literal(value: string): Notice {
  if (value === '' || /[\n\r]/.test(value)) {
    return { markdown: escapeMarkdownInline(value), plain: value };
  }
  return { markdown: code(value), plain: value };
}

/** Copy-back identifiers joined with a separator, each in its own code span in `content[]`. */
export function literalList(values: readonly string[], separator = ', '): Notice {
  if (values.length === 0) return { markdown: '', plain: '' };
  const sep = escapeSegment(separator, false, false);
  return {
    markdown: values.map((value) => literal(value).markdown).join(sep),
    plain: values.join(separator),
  };
}

/**
 * Tagged template for a notice that quotes copy-back identifiers via `literal()` or `literalList()`.
 * Static text and plain interpolated values are escaped in `content[]`; `Notice` values keep their
 * code spans.
 */
export function notice(strings: TemplateStringsArray, ...parts: readonly NoticePart[]): Notice {
  const plainParts: string[] = [];
  const markdownParts: string[] = [];

  for (let i = 0; i < strings.length; i++) {
    const raw = strings[i] ?? '';
    const hasLeftCode = i > 0;
    const hasRightCode = i < parts.length;
    if (raw.length > 0) {
      plainParts.push(raw);
      markdownParts.push(escapeSegment(raw, !hasLeftCode, !hasRightCode));
    }
    if (i < parts.length) {
      const part = parts[i];
      if (typeof part === 'object' && part !== null) {
        plainParts.push(part.plain);
        markdownParts.push(part.markdown);
      } else {
        const text = String(part);
        plainParts.push(text);
        markdownParts.push(
          escapeSegment(
            text,
            i === 0 && raw.length === 0,
            i === parts.length - 1 && (strings[i + 1]?.length ?? 0) === 0,
          ),
        );
      }
    }
  }

  return { markdown: markdownParts.join(''), plain: plainParts.join('') };
}

/** Joins notice sentences with `separator`, skipping `undefined` and empty entries. */
export function joinNotices(
  sentences: readonly NoticeInput[],
  separator = ' ',
): Notice | undefined {
  const parts = sentences
    .filter((sentence): sentence is Notice | string => sentence !== undefined)
    .map((sentence) =>
      typeof sentence === 'string'
        ? { markdown: escapeMarkdownInline(sentence), plain: sentence }
        : sentence,
    )
    .filter((part) => part.plain.length > 0);
  if (parts.length === 0) return undefined;
  const sep = escapeSegment(separator, false, false);
  return {
    markdown: parts.map((part) => part.markdown).join(sep),
    plain: parts.map((part) => part.plain).join(separator),
  };
}

/** Renders a chart service conversion notice with code spans for the column and indicator. */
export function renderChartNotice(text: string): NoticeInput {
  const converted = parseConversionNotice(text);
  if (!converted) return text;
  return notice`The values of ${literal(converted.column)} are those of its indicator multiplied by ${converted.conversionFactor}, and the unit given here may describe them before that. Compare it with ${literal(converted.indicator)} before citing it.`;
}

/**
 * Writes every given sentence as one notice. Call it once per result: the framework keeps only the
 * last notice written.
 */
export function setNotice(ctx: Pick<Context, 'enrich'>, sentences: readonly NoticeInput[]): void {
  const joined = joinNotices(sentences);
  if (!joined) return;
  if (renderedByPlain.size >= MAX_RENDERED && !renderedByPlain.has(joined.plain)) {
    const oldest = renderedByPlain.keys().next().value;
    if (oldest !== undefined) renderedByPlain.delete(oldest);
  }
  renderedByPlain.set(joined.plain, joined.markdown);
  ctx.enrich.notice(joined.plain);
}

/** The `enrichmentTrailer` entry for `notice`: a block quote, as the framework's own is. */
export const noticeTrailer = {
  render: (text: string | undefined): string => {
    const plain = text ?? '';
    const rendered = renderedByPlain.get(plain) ?? escapeMarkdownInline(plain);
    return `> ${rendered.replaceAll('\n', '\n> ')}`;
  },
};

/**
 * Escapes an inline text segment, anchoring interior boundaries adjacent to code spans with `,`
 * so interior spaces are not encoded as `&#32;` while true line edges still escape block syntax.
 */
function escapeSegment(text: string, atStart: boolean, atEnd: boolean): string {
  if (text.length === 0) return '';
  const anchorLeft = !atStart && !text.startsWith('\n');
  const anchorRight = !atEnd && !text.endsWith('\n');
  if (!anchorLeft && !anchorRight) return escapeMarkdownInline(text);
  const anchored = `${anchorLeft ? ',' : ''}${text}${anchorRight ? ',' : ''}`;
  const escaped = escapeMarkdownInline(anchored);
  return escaped.slice(anchorLeft ? 1 : 0, anchorRight ? -1 : undefined);
}
