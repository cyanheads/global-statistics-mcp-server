/**
 * @fileoverview Reads a tool's `content[]` the way a Markdown reader shows it, for comparing with
 * `structuredContent`: escapes and code marks are taken off, and every labeled value is kept apart.
 * @module tests/helpers/markdown-reader
 */

/** A code span, a backslash escape (of a line break too), or a character reference. */
const MARKS =
  /(?<!\\)(?<ticks>`+)(?<code>[\s\S]*?[^`])\k<ticks>(?!`)|\\(?<escaped>[!-/:-@[-`{-~\n])|&#(?<reference>\d+);|&(?<entity>amp|gt|lt);/g;

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', gt: '>', lt: '<' };

/** Markdown as the text a reader sees. Emphasis, links and HTML that were not escaped stay in it. */
export function readText(markdown: string): string {
  return markdown.replace(MARKS, (...match) => {
    const { code, entity, escaped, reference } = match.at(-1) as Record<string, string | undefined>;
    if (code !== undefined) return /^ .*[^ ].* $/s.test(code) ? code.slice(1, -1) : code;
    if (escaped !== undefined) return escaped;
    return entity === undefined ? String.fromCodePoint(Number(reference)) : `${ENTITIES[entity]}`;
  });
}

/** One heading and the `- **Label:** value` lines under it. */
export interface ReadSection {
  readonly fields: Readonly<Record<string, string>>;
  readonly heading: string;
}

/** Every `###` section, with its values as a reader sees them. */
export function readSections(markdown: string): ReadSection[] {
  return markdown
    .split(/^### /m)
    .slice(1)
    .map((section) => {
      const [heading = '', ...rest] = section.split('\n');
      const items = rest
        .join('\n')
        .trim()
        .split(/^- (?=\*\*)/m)
        .slice(1);
      const fields = items.map((item) => {
        const [, label = '', value = ''] = /^\*\*(.+?):\*\* ([\s\S]*)$/.exec(item.trimEnd()) ?? [];
        return [label, readText(value)];
      });
      return { fields: Object.fromEntries(fields), heading: readText(heading) };
    });
}

/** The text blocks of a result, as one string. */
export function textOf(
  content: readonly { readonly text?: string; readonly type: string }[],
): string {
  return content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
}

/** What stands under one heading, up to the next. */
export interface ReadPart {
  /** `Label: value` items, in order. A label can come twice. */
  readonly fields: readonly (readonly [label: string, value: string])[];
  /** Items without a label. */
  readonly items: readonly string[];
  /** Everything that is none of the others. */
  readonly paragraphs: readonly string[];
  /** Block quotes, with their paragraphs kept apart. */
  readonly quotes: readonly string[];
  /** The rows of its table, headings first. */
  readonly table: readonly (readonly string[])[];
}

/** One line of a table. A cell can hold an escaped `|`, even in a code span. */
const readCells = (line: string): string[] =>
  line
    .replace(/^\| ?| ?\|$/g, '')
    .split(/ \| /)
    .map((cell) => readText(cell.trim().replaceAll('\\|', '|')));

/** A link that is all there is to a value reads as its address. */
function readValue(value: string): string {
  const link = /^\[[^\]]+\]\(<(?<address>(?:\\.|[^\\<>])+)>\)$/.exec(value)?.groups;
  return link?.address?.replace(/\\([\\<>&])/g, '$1') ?? readText(value);
}

/**
 * A whole result by heading, as `Columns > life_expectancy` for one under another. Text that wasn't
 * escaped shows as a part, an item or a cell that shouldn't be there.
 */
export function readParts(markdown: string): Record<string, ReadPart> {
  const parts: Record<string, ReadPart> = {};
  let above = '';
  const sections = markdown.split(/^(?=#{1,6} )/m);
  if (!sections[0]?.startsWith('#')) throw new Error(`No heading comes first: ${sections[0]}`);
  for (const section of sections) {
    const [, marks = '', title = '', body = ''] = /^(#+) (.*)\n?([\s\S]*)$/.exec(section) ?? [];
    const heading = readText(title);
    if (marks.length < 4) above = heading;
    const path = marks.length < 4 ? heading : `${above} > ${heading}`;
    if (path in parts) throw new Error(`There are two parts called ${path}`);
    parts[path] = readBody(body);
  }
  return parts;
}

/** A line break that no backslash escapes. An escaped one is part of a value. */
const LINE_END = /(?<=(?:^|[^\\])(?:\\\\)*)\n/;

function readBody(body: string): ReadPart {
  const fields: [string, string][] = [];
  const items: string[] = [];
  const paragraphs: string[] = [];
  const quotes: string[] = [];
  const table: string[][] = [];
  let quoted: string[] = [];
  for (const line of [...body.split(LINE_END), '']) {
    if (line.startsWith('>')) {
      quoted.push(line.replace(/^> ?/gm, ''));
      continue;
    }
    if (quoted.length > 0) quotes.push(readText(quoted.join('\n')));
    quoted = [];
    const field = /^- \*\*(.+?):\*\* ([\s\S]*)$/.exec(line);
    if (field) fields.push([field[1] ?? '', readValue(field[2] ?? '')]);
    else if (line.startsWith('- ')) items.push(readText(line.slice(2)));
    else if (/^\|( --- \|)+$/.test(line)) continue;
    else if (line.startsWith('|')) table.push(readCells(line));
    else if (line) paragraphs.push(readText(line));
  }
  return { fields, items, paragraphs, quotes, table };
}
