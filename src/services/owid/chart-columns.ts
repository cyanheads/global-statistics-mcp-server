/**
 * @fileoverview What a chart's columns are, from its metadata and, when there is a CSV, the names in
 * its header.
 * @module services/owid/chart-columns
 */

import { type AnnotationRecord, readAnnotations } from './annotations.js';
import { citationFromChart } from './credit.js';
import { type ColumnSpec, valueTypeFor } from './data-table.js';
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

/** Why a header row can't be matched to the metadata. */
export type HeaderProblem =
  | { readonly column: string; readonly kind: 'duplicate_column' }
  /** The header isn't an entity, an optional code, a time and at least one more column. */
  | { readonly header: readonly string[]; readonly kind: 'not_a_dataset' }
  /** CSV columns that no metadata entry describes, so their types and units are unknown. */
  | {
      readonly columns: readonly string[];
      readonly kind: 'undescribed_columns';
      readonly unusedKeys: readonly string[];
    }
  | { readonly header: string; readonly kind: 'unknown_time_header' };

/** What the header row settles. */
export interface Layout {
  readonly columns: readonly ColumnSpec[];
  readonly timeKind: TimeKind;
}

/** Suffixes the CSV adds to a name the metadata has without them, in the order it adds them. */
const PINNED_TIME = /__in_(?:(?!__).)+$/;
/** Ends the name of a column of projected values. */
export const PROJECTED_SUFFIX = '__projected';

/** The column of times that a pinned or carried-over value is really from. */
const ORIGINAL_TIME = /__original_(?<period>[a-z]+)$/;

/** How the name of a column's original-time column begins; the period's unit follows. */
export function originalTimePrefix(column: string): string {
  return `${column}__original_`;
}

/** Match the header to the metadata, or say why it can't be. */
export function readLayout(
  header: readonly string[],
  metadata: ReadonlyMap<string, ChartColumnMetadata>,
): HeaderProblem | Layout {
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
): HeaderProblem | Map<string, ChartColumnMetadata> {
  const entries = valueEntries(metadata);
  const matches = new Map<string, ChartColumnMetadata>();
  const usedKeys = new Set<string>();
  const match = (name: string, [key, entry]: readonly [string, ChartColumnMetadata]): void => {
    matches.set(name, entry);
    usedKeys.add(key);
  };

  for (const name of names) {
    const withoutProjected = withoutProjection(name);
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
  const role = name.endsWith(PROJECTED_SUFFIX) ? 'projection' : 'observation';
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

function withoutProjection(name: string): string {
  return name.endsWith(PROJECTED_SUFFIX) ? name.slice(0, -PROJECTED_SUFFIX.length) : name;
}
