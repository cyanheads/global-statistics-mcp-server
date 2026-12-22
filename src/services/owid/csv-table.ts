/**
 * @fileoverview Reads a chart's CSV into a table as it downloads.
 * @module services/owid/csv-table
 */

import { type AnnotationRecord, readAnnotations } from './annotations.js';
import { citationFromChart } from './credit.js';
import {
  type ColumnSpec,
  copyOf,
  type DuplicateRowProblem,
  TableBuilder,
  type TableResult,
  valueTypeFor,
} from './data-table.js';
import { type TimeKind, timeKindFromHeader } from './periods.js';

/** One entry of `columns` in a chart's `.metadata.json`, reduced to what a table needs. */
export interface ChartColumnMetadata {
  readonly annotations?: readonly AnnotationRecord[] | undefined;
  readonly citationLong?: string | undefined;
  readonly descriptionShort?: string | undefined;
  readonly lastUpdated?: string | undefined;
  /** Absent only on the entry shared by the `__original_<period>` columns. */
  readonly owidVariableId?: number | undefined;
  readonly shortUnit?: string | undefined;
  readonly timespan?: string | undefined;
  readonly titleLong?: string | undefined;
  readonly titleShort?: string | undefined;
  readonly type?: string | undefined;
  readonly unit?: string | undefined;
}

/**
 * Why a CSV can't be served. `record` counts from 1 with the header as the first. Any text in here
 * comes from the upstream's file.
 */
export type CsvProblem =
  | DuplicateRowProblem
  /** Not UTF-8. */
  | { readonly kind: 'bad_encoding' }
  | {
      readonly column: string;
      readonly kind: 'bad_number';
      readonly record: number;
      readonly text: string;
    }
  /** A quote in the middle of a field, or one that never closes. */
  | { readonly kind: 'bad_quoting'; readonly record: number }
  | {
      readonly kind: 'bad_time';
      readonly record: number;
      readonly text: string;
      readonly timeKind: TimeKind;
    }
  | { readonly kind: 'blank_entity'; readonly record: number }
  | { readonly column: string; readonly kind: 'duplicate_column' }
  /** The header isn't an entity, an optional code, a time and at least one more column. */
  | { readonly header: readonly string[]; readonly kind: 'not_a_dataset' }
  /** CSV columns that no metadata entry describes, so their types and units are unknown. */
  | {
      readonly columns: readonly string[];
      readonly kind: 'undescribed_columns';
      readonly unusedKeys: readonly string[];
    }
  | { readonly header: string; readonly kind: 'unknown_time_header' }
  | {
      readonly expected: number;
      readonly found: number;
      readonly kind: 'wrong_field_count';
      readonly record: number;
    };

/** Outcome of {@link CsvTableParser.finish}. */
export type CsvTableResult =
  { readonly ok: false; readonly problem: CsvProblem } | Extract<TableResult, { ok: true }>;

/** What the header row settles. */
interface Layout {
  readonly columns: readonly ColumnSpec[];
  readonly timeKind: TimeKind;
}

/** The header, read, with the table it fills. */
interface Body extends Layout {
  readonly builder: TableBuilder;
  readonly fieldCount: number;
}

/** Where the parser stands between two characters. */
const FIELD_START = 0;
const UNQUOTED = 1;
const QUOTED = 2;
/** After a quote inside a quoted field: the field's end, or the first half of an escaped quote. */
const QUOTE_SEEN = 3;
/** After a quoted field and a carriage return, where only a line feed may follow. */
const QUOTE_AND_CR_SEEN = 4;
type State =
  | typeof FIELD_START
  | typeof UNQUOTED
  | typeof QUOTED
  | typeof QUOTE_SEEN
  | typeof QUOTE_AND_CR_SEEN;

const LF = 10;
const CR = 13;
const QUOTE = 34;
const COMMA = 44;
const MINUS = 45;
const POINT = 46;
const ZERO = 48;

/**
 * An RFC 4180 parser that takes the file in chunks cut anywhere, even inside a quoted field, a line
 * ending or a character. Feed it with {@link write} until that returns a problem or the download
 * ends, then call {@link finish}.
 *
 * The metadata comes first because it says which columns are numbers. A cell that is blank or holds
 * only spaces is a missing value, never 0.
 */
export class CsvTableParser {
  readonly #decoder = new TextDecoder('utf-8', { fatal: true });
  readonly #metadata: ReadonlyMap<string, ChartColumnMetadata>;
  #body: Body | undefined;
  #code = '';
  #entity = '';
  /**
   * How the record that gave the current entity and code began in the file, up to its time. Empty
   * when that record was cut by the end of a chunk.
   */
  #entityPrefix = '';
  /** Fields read so far in this record. */
  #fields = 0;
  readonly #header: string[] = [];
  /** The part of the current field that came before the text being scanned. */
  #pending = '';
  #problem: CsvProblem | undefined;
  #record = 1;
  #state: State = FIELD_START;
  /** Position of the time field: after the entity and an optional code, before the values. */
  #timePosition = -1;

  /** @param metadata The chart's column entries by key, in the order the metadata lists them. */
  constructor(metadata: ReadonlyMap<string, ChartColumnMetadata>) {
    this.#metadata = metadata;
  }

  /**
   * Parse the next chunk. Returns the first problem found, after which further chunks are ignored
   * and the download can stop.
   */
  write(chunk: Uint8Array): CsvProblem | undefined {
    if (!this.#problem) this.#decodeAndScan(() => this.#decoder.decode(chunk, { stream: true }));
    return this.#problem;
  }

  /** Parse what is left after the last chunk and build the table. */
  finish(): CsvTableResult {
    if (!this.#problem) this.#decodeAndScan(() => this.#decoder.decode());
    if (!this.#problem) this.#endFile();
    if (this.#problem) return { ok: false, problem: this.#problem };
    if (!this.#body) return { ok: false, problem: { header: [], kind: 'not_a_dataset' } };
    return this.#body.builder.finish();
  }

  #decodeAndScan(decode: () => string): void {
    let text: string;
    try {
      text = decode();
    } catch {
      this.#problem = { kind: 'bad_encoding' };
      return;
    }
    this.#scan(text);
  }

  #scan(text: string): void {
    let state = this.#state;
    let recordStart = -1;
    let start = 0;
    if (state === FIELD_START && this.#fields === 0) {
      recordStart = 0;
      start = this.#skipSameEntity(text, 0);
    }
    for (let index = start; index < text.length; index++) {
      const char = text.charCodeAt(index);
      if (state === QUOTED) {
        if (char !== QUOTE) continue;
        this.#pending += text.slice(start, index);
        state = QUOTE_SEEN;
        continue;
      }
      if (state <= UNQUOTED) {
        if (char === COMMA || char === LF) {
          this.#endUnquoted(text, start, index, char === LF);
        } else if (char !== QUOTE) {
          state = UNQUOTED;
          continue;
        } else if (state === FIELD_START) {
          state = QUOTED;
          start = index + 1;
          continue;
        } else {
          this.#failQuoting();
          return;
        }
      } else if (char === LF || (char === COMMA && state === QUOTE_SEEN)) {
        this.#endQuoted();
      } else if (char === QUOTE && state === QUOTE_SEEN) {
        this.#pending += '"';
        state = QUOTED;
        start = index + 1;
        continue;
      } else if (char === CR && state === QUOTE_SEEN) {
        state = QUOTE_AND_CR_SEEN;
        continue;
      } else {
        this.#failQuoting();
        return;
      }

      state = FIELD_START;
      start = index + 1;
      if (char === LF) {
        this.#endRecord();
        if (this.#problem) return;
        recordStart = start;
        start = this.#skipSameEntity(text, start);
        index = start - 1;
      } else if (this.#fields === this.#timePosition && recordStart >= 0) {
        this.#entityPrefix = text.slice(recordStart, start);
      }
    }
    if (state === UNQUOTED || state === QUOTED) this.#pending += text.slice(start);
    this.#state = state;
  }

  /**
   * Rows come grouped by entity, so most begin with the same characters as the one before. When
   * this one does, its entity and code are known already: go straight to its time.
   */
  #skipSameEntity(text: string, recordStart: number): number {
    if (!this.#entityPrefix || !text.startsWith(this.#entityPrefix, recordStart)) {
      return recordStart;
    }
    this.#fields = this.#timePosition;
    return recordStart + this.#entityPrefix.length;
  }

  /** The last record may end without a line feed. */
  #endFile(): void {
    if (this.#state === FIELD_START && this.#fields === 0) return;
    if (this.#state === QUOTED) {
      this.#failQuoting();
      return;
    }
    if (this.#state <= UNQUOTED) this.#endUnquoted('', 0, 0, true);
    else this.#endQuoted();
    this.#endRecord();
  }

  #endUnquoted(text: string, start: number, end: number, isLast: boolean): void {
    let source = text;
    let from = start;
    let to = end;
    if (this.#pending) {
      source = this.#pending + text.slice(start, end);
      this.#pending = '';
      from = 0;
      to = source.length;
    }
    if (isLast && to > from && source.charCodeAt(to - 1) === CR) to--;
    this.#endField(source, from, to);
  }

  #endQuoted(): void {
    const value = this.#pending;
    this.#pending = '';
    this.#endField(value, 0, value.length);
  }

  /** Take in the field that `source` holds between two positions. */
  #endField(source: string, from: number, to: number): void {
    const position = this.#fields++;
    const body = this.#body;
    if (!body) {
      this.#header.push(copyOf(source.slice(from, to)));
    } else if (position > this.#timePosition) {
      if (to > from) this.#readCell(body, position - this.#timePosition - 1, source, from, to);
    } else if (position === this.#timePosition) {
      this.#startRow(body, source.slice(from, to));
    } else if (position > 0) {
      this.#code = source.slice(from, to);
    } else {
      this.#entity = source.slice(from, to);
      this.#entityPrefix = '';
    }
  }

  #endRecord(): void {
    const found = this.#fields;
    this.#fields = 0;
    const body = this.#body;
    if (!body) {
      this.#readHeader();
    } else if (found !== body.fieldCount && !(found === 1 && this.#entity === '')) {
      // The exception is a blank line, which holds nothing.
      this.#problem = {
        expected: body.fieldCount,
        found,
        kind: 'wrong_field_count',
        record: this.#record,
      };
    }
    this.#record++;
  }

  #readHeader(): void {
    const layout = readLayout(this.#header, this.#metadata);
    if ('kind' in layout) {
      this.#problem = layout;
      return;
    }
    this.#body = {
      ...layout,
      builder: new TableBuilder(layout.timeKind, layout.columns),
      fieldCount: this.#header.length,
    };
    this.#timePosition = this.#header.length - layout.columns.length - 1;
  }

  #startRow({ builder, timeKind }: Body, time: string): void {
    if (this.#entity.trim() === '') {
      this.#problem ??= { kind: 'blank_entity', record: this.#record };
      return;
    }
    const timeIndex = builder.timeIndex(time);
    if (timeIndex === undefined) {
      this.#problem ??= { kind: 'bad_time', record: this.#record, text: time, timeKind };
      return;
    }
    builder.startRow(builder.entityIndex(this.#entity, this.#code), timeIndex);
  }

  #readCell(
    { builder, columns }: Body,
    index: number,
    source: string,
    from: number,
    to: number,
  ): void {
    const column = columns[index];
    // A field past the last column is reported when its record ends.
    if (!column) return;
    if (column.valueType === 'number') {
      const value = readNumber(source, from, to);
      if (value !== undefined) {
        builder.setNumber(index, value);
        return;
      }
    }
    const text = source.slice(from, to);
    if (text.trim() === '') return;
    if (column.valueType === 'text') builder.setText(index, text);
    else this.#problem ??= { column: column.name, kind: 'bad_number', record: this.#record, text };
  }

  #failQuoting(): void {
    // Stray quotes this early mean another format, such as an error message in JSON.
    this.#problem ??= this.#body
      ? { kind: 'bad_quoting', record: this.#record }
      : { header: this.#header, kind: 'not_a_dataset' };
  }
}

/** Doubles hold integers of this many digits, and these powers of ten, without rounding. */
const EXACT_DIGITS = 15;
const POWERS_OF_TEN = Array.from({ length: EXACT_DIGITS + 1 }, (_, exponent) => 10 ** exponent);

const DECIMAL_NUMBER = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;

/**
 * The decimal number between two positions, or `undefined` when there is anything else, a blank
 * included. Short plain decimals, nearly every cell, are read without making a string: their digits
 * and their power of ten are both exact, so one division rounds to the same double as `Number()`.
 */
export function readNumber(source: string, from: number, to: number): number | undefined {
  const isNegative = source.charCodeAt(from) === MINUS;
  let digits = 0;
  let pointAt = -1;
  let whole = 0;
  for (let index = isNegative ? from + 1 : from; index < to; index++) {
    const digit = source.charCodeAt(index) - ZERO;
    if (digit >= 0 && digit <= 9) {
      whole = whole * 10 + digit;
      digits++;
    } else if (digit === POINT - ZERO && pointAt < 0) {
      pointAt = index;
    } else {
      digits = 0;
      break;
    }
  }
  if (digits > 0 && digits <= EXACT_DIGITS) {
    const decimals = pointAt < 0 ? 0 : to - pointAt - 1;
    const value = whole / (POWERS_OF_TEN[decimals] as number);
    return isNegative ? -value : value;
  }

  const text = source.slice(from, to);
  const value = DECIMAL_NUMBER.test(text) ? Number(text) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

/** Suffixes the CSV adds to a name the metadata has without them, in the order it adds them. */
const PINNED_TIME = /__in_(?:(?!__).)+$/;
const PROJECTED = /__projected$/;
/** The column of times that a pinned or carried-over value is really from. */
const ORIGINAL_TIME = /__original_(?<period>[a-z]+)$/;

/** Match the header to the metadata, or say why it can't be. */
function readLayout(
  header: readonly string[],
  metadata: ReadonlyMap<string, ChartColumnMetadata>,
): CsvProblem | Layout {
  const hasCode = header[1]?.toLowerCase() === 'code';
  const timePosition = hasCode ? 2 : 1;
  const timeHeader = header[timePosition];
  const names = header.slice(timePosition + 1);
  if (header[0]?.toLowerCase() !== 'entity' || timeHeader === undefined || names.length === 0) {
    return { header, kind: 'not_a_dataset' };
  }
  const timeKind = timeKindFromHeader(timeHeader);
  if (!timeKind) return { header: timeHeader, kind: 'unknown_time_header' };

  const known = new Set<string>();
  for (const name of names) {
    if (known.has(name)) return { column: name, kind: 'duplicate_column' };
    known.add(name);
  }
  const isOriginalTime = (name: string): boolean =>
    ORIGINAL_TIME.test(name) && known.has(name.replace(ORIGINAL_TIME, ''));

  const valueNames = names.filter((name) => !isOriginalTime(name));
  const matches = matchColumns(valueNames, metadata);
  if (!(matches instanceof Map)) return matches;
  return {
    columns: names.map((name) => {
      const entry = matches.get(name);
      return entry
        ? describeColumn(name, entry, timeKind, valueNames.length === 1)
        : describeOriginalTime(name);
    }),
    timeKind,
  };
}

/**
 * The columns a chart's metadata describes, by its key, for when there is no CSV. Three things only
 * the CSV shows: a projection's `role`, the suffixes its header adds to a name, and the time unit,
 * so annotations keep the unit they are written in.
 */
export function describeColumns(
  metadata: ReadonlyMap<string, ChartColumnMetadata>,
): ReadonlyMap<string, ColumnSpec> {
  const entries = valueEntries(metadata);
  return new Map(
    entries.map(([key, entry]) => [
      key,
      describeColumn(key, entry, undefined, entries.length === 1),
    ]),
  );
}

/** The entries of value columns. The one for the original-time columns names no indicator. */
function valueEntries(
  metadata: ReadonlyMap<string, ChartColumnMetadata>,
): readonly (readonly [string, ChartColumnMetadata])[] {
  return [...metadata].filter(
    ([, entry]) => entry.owidVariableId !== undefined || !timeKindFromHeader(entry.type ?? ''),
  );
}

/** Find each column's metadata: by name where the two files agree on one, otherwise by position. */
function matchColumns(
  names: readonly string[],
  metadata: ReadonlyMap<string, ChartColumnMetadata>,
): CsvProblem | Map<string, ChartColumnMetadata> {
  const entries = valueEntries(metadata);
  const matches = new Map<string, ChartColumnMetadata>();
  const usedKeys = new Set<string>();
  const match = (name: string, [key, entry]: readonly [string, ChartColumnMetadata]): void => {
    matches.set(name, entry);
    usedKeys.add(key);
  };

  for (const name of names) {
    const withoutProjected = name.replace(PROJECTED, '');
    const spellings = [name, withoutProjected, withoutProjected.replace(PINNED_TIME, '')];
    const entry =
      spellings.map((spelling) => entries.find(([key]) => key === spelling)).find(Boolean) ??
      spellings.map((spelling) => onlyEntrySpelled(spelling, entries)).find(Boolean);
    if (entry) match(name, entry);
  }

  const columns = names.filter((name) => !matches.has(name));
  if (columns.length === 0) return matches;
  const unused = entries.filter(([key]) => !usedKeys.has(key));
  // Parsed JSON lists integer-like keys first whatever the file's order was, so with one of those
  // among several, position says nothing.
  const isOrderKnown = unused.length === 1 || !unused.some(([key]) => /^(0|[1-9]\d*)$/.test(key));
  if (columns.length !== unused.length || !isOrderKnown) {
    return { columns, kind: 'undescribed_columns', unusedKeys: unused.map(([key]) => key) };
  }
  for (const [index, name] of columns.entries()) {
    match(name, unused[index] as [string, ChartColumnMetadata]);
  }
  return matches;
}

/** How the CSV writes the display name of an indicator that has no short name. */
export function spellAsCsv(displayName: string): string {
  return displayName.toLowerCase().replace(/\s+/g, '_');
}

/** The entry whose key the CSV would write as `spelling`. Two such keys settle nothing. */
function onlyEntrySpelled<T extends readonly [string, unknown]>(
  spelling: string,
  entries: readonly T[],
): T | undefined {
  const [entry, ...others] = entries.filter(([key]) => spellAsCsv(key) === spelling);
  return others.length === 0 ? entry : undefined;
}

function describeColumn(
  name: string,
  entry: ChartColumnMetadata,
  timeKind: TimeKind | undefined,
  isOnlyColumn: boolean,
): ColumnSpec {
  const details = {
    annotations: readAnnotations(entry.annotations ?? [], timeKind),
    ...(entry.citationLong && { citation: citationFromChart(entry.citationLong) }),
    ...(entry.descriptionShort && { description: entry.descriptionShort }),
    ...(entry.owidVariableId !== undefined && { indicatorId: entry.owidVariableId }),
    ...(entry.lastUpdated && { lastUpdated: entry.lastUpdated }),
    name,
    ...(entry.shortUnit && { shortUnit: entry.shortUnit }),
    ...(entry.timespan && { timespan: entry.timespan }),
    title: entry.titleShort || entry.titleLong || name,
    ...(entry.unit && { unit: entry.unit }),
  };
  const role = PROJECTED.test(name) ? 'projection' : 'observation';
  if (valueTypeFor(entry.type) === 'number') return { ...details, role, valueType: 'number' };
  // Beside other columns, an entity's world region is a label and not something observed.
  const isRegionLabel = entry.type === 'Continent' && !isOnlyColumn;
  return { ...details, role: isRegionLabel ? 'label' : role, valueType: 'text' };
}

function describeOriginalTime(name: string): ColumnSpec {
  const period = ORIGINAL_TIME.exec(name)?.groups?.period ?? 'time';
  return {
    annotations: [],
    description: `The ${period} the value in ${name.replace(ORIGINAL_TIME, '')} is from. Blank where that is the row's own ${period}.`,
    name,
    role: 'label',
    title: `Original ${period}`,
    valueType: 'text',
  };
}
