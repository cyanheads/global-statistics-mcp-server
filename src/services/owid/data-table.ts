/**
 * @fileoverview The in-memory table that charts and indicators both load into, and its builder.
 * @module services/owid/data-table
 *
 * Values are held by column in typed arrays, because row objects take about ten times the memory.
 */

import type { ColumnAnnotation } from './annotations.js';
import { type Period, readAxisLabel, type TimeAxis, type TimeKind } from './periods.js';
import { type EntityKind, findRegion, findRegions, kindOf, type Region } from './regions.js';

/** A country, region or anything else a dataset has values for. */
export interface TableEntity {
  /** The upstream's code, or the regions table's code for the name when the upstream leaves it out. */
  readonly code?: string;
  /**
   * Set on a country that no longer exists, such as the USSR. Its successors are countries too, often
   * with values for the same times. Absent on a former state whose name the regions table lacks.
   */
  readonly isFormer?: true;
  readonly kind: EntityKind;
  readonly name: string;
}

function entityFromRegion(
  name: string,
  code: string | undefined,
  region: Region | undefined,
): TableEntity {
  const knownCode = code || region?.code;
  return {
    ...(knownCode && { code: knownCode }),
    ...(region?.isHistorical && { isFormer: true }),
    kind: kindOf(region, name),
    name,
  };
}

/** An entity as tables and records list it, from the name and code the upstream gives. */
export function identifyEntity(name: string, code?: string): TableEntity {
  return entityFromRegion(name, code, findRegion(name, code || undefined));
}

/**
 * Identify every entity in one dataset together using two-pass region resolution ({@link findRegions}),
 * so blank-code country aliases are promoted only when their target country code is unclaimed.
 */
export function identifyEntities(
  entities: readonly { readonly code?: string | undefined; readonly name: string }[],
): TableEntity[] {
  const regions = findRegions(entities);
  return entities.map(({ code, name }, index) => entityFromRegion(name, code, regions[index]));
}

/** The order a table lists entities in: by name, by character code. */
export function compareNames(a: { readonly name: string }, b: { readonly name: string }): number {
  return a.name < b.name ? -1 : 1;
}

/** What a column is, apart from its values. */
export interface ColumnDetails {
  readonly annotations: readonly ColumnAnnotation[];
  /** Credit for the producers. Absent when the upstream names none. */
  readonly citation?: string;
  readonly description?: string;
  readonly indicatorId?: number;
  readonly lastUpdated?: string;
  /** Unique in the table. Titles aren't. */
  readonly name: string;
  readonly shortUnit?: string;
  readonly timespan?: string;
  readonly title: string;
  readonly unit?: string;
}

/** A column of numbers, before it has any. */
export interface NumberColumnSpec extends ColumnDetails {
  readonly role: 'observation' | 'projection';
  readonly valueType: 'number';
}

/**
 * A column of text, before it has any. A `label` describes the entity or another column, so it
 * never makes a row count as having a value and is only shown when asked for by name.
 */
export interface TextColumnSpec extends ColumnDetails {
  readonly role: 'label' | 'observation' | 'projection';
  readonly valueType: 'text';
}

/** A column before it has values. */
export type ColumnSpec = NumberColumnSpec | TextColumnSpec;

/** A column with what its source says about it beyond what a result shows. */
export interface ColumnDocumentation {
  readonly column: ColumnSpec;
  /** The upstream's whole citation, where `column.citation` is only the clause naming producers. */
  readonly fullCitation?: string;
  readonly keyPoints?: string;
  readonly nextUpdate?: string;
  /** Which source covers which years, and how they were joined. */
  readonly processing?: string;
}

/** A column of numbers, one per row. `NaN` marks a missing value. */
export interface NumberColumn extends NumberColumnSpec {
  readonly values: Float64Array;
}

/** A column of text, one index into `labels` per row. {@link NO_LABEL} marks a missing value. */
export interface TextColumn extends TextColumnSpec {
  readonly codes: Int32Array;
  readonly labels: readonly string[];
}

/** A column with its values. */
export type TableColumn = NumberColumn | TextColumn;

/**
 * A loaded dataset. Rows are ordered by entity name (by character code), then time, with one row for
 * each pair.
 */
export interface DataTable {
  readonly columns: readonly TableColumn[];
  readonly entities: readonly TableEntity[];
  /** Entity `e` has the rows from `entityRows[e]` up to, not including, `entityRows[e + 1]`. */
  readonly entityRows: Uint32Array;
  readonly rowCount: number;
  /** Index into `entities` for each row. */
  readonly rowEntity: Uint32Array;
  /** Index into `timeAxis.periods` for each row. */
  readonly rowTime: Uint32Array;
  readonly timeAxis: TimeAxis;
}

/** Rows that can't be told apart, so the dataset has two answers for one question. */
export interface DuplicateRowProblem {
  readonly entity: string;
  readonly kind: 'duplicate_row';
  readonly time: string;
}

/** Outcome of {@link TableBuilder.finish}. */
export type TableResult =
  | { readonly ok: false; readonly problem: DuplicateRowProblem }
  | { readonly ok: true; readonly table: DataTable };

/** Code of a missing value in {@link TextColumn.codes}. */
export const NO_LABEL = -1;

const INITIAL_ROWS = 1024;

/**
 * Upstream types whose values are numbers: the first row is what indicator records say, the rest
 * what chart metadata says.
 */
const NUMBER_TYPES: ReadonlySet<string> = new Set([
  ...['float', 'int'],
  ...['Numeric', 'Integer', 'Currency', 'Ratio', 'Population', 'PopulationDensity', 'Age', 'Year'],
  ...['Percentage', 'RelativePercentage', 'DecimalPercentage', 'PercentChangeOverTime'],
]);

/**
 * How to hold a column of the given upstream type. Anything not known to be numeric is text, which
 * keeps each value as it was published.
 */
export function valueTypeFor(upstreamType: string | undefined): ColumnSpec['valueType'] {
  return upstreamType !== undefined && NUMBER_TYPES.has(upstreamType) ? 'number' : 'text';
}

/** A column's value in one row, or `undefined` when it has none. */
export function readCell(column: TableColumn, row: number): number | string | undefined {
  if (column.valueType === 'text') return column.labels[column.codes[row] ?? NO_LABEL];
  const value = column.values[row];
  return Number.isNaN(value) ? undefined : value;
}

/** What a table costs a size-limited cache: its arrays, and two bytes per character of text. */
export function tableByteSize(table: DataTable): number {
  let bytes = table.entityRows.byteLength + table.rowEntity.byteLength + table.rowTime.byteLength;
  for (const entity of table.entities)
    bytes += 2 * (entity.name.length + (entity.code?.length ?? 0));
  for (const period of table.timeAxis.periods) bytes += 2 * period.label.length;
  for (const column of table.columns) {
    if (column.valueType === 'number') {
      bytes += column.values.byteLength;
    } else {
      bytes += column.codes.byteLength;
      for (const label of column.labels) bytes += 2 * label.length;
    }
  }
  return bytes;
}

/** A column's growing storage. */
type ColumnStore =
  | { readonly spec: NumberColumnSpec; values: Float64Array<ArrayBuffer> }
  | {
      readonly codeByLabel: Map<string, number>;
      codes: Int32Array<ArrayBuffer>;
      readonly labels: string[];
      readonly spec: TextColumnSpec;
    };

/**
 * Collects rows in any order and turns them into a {@link DataTable}. Look up the row's entity and
 * time, start the row, then set the cells it has; the rest stay missing.
 *
 * The names, labels and codes it keeps are copied with {@link copyOf}; the column specs are not.
 */
export class TableBuilder {
  readonly #columns: readonly ColumnStore[];
  readonly #entities: { readonly code?: string; readonly name: string }[] = [];
  readonly #entityIndexes = new Map<string, number>();
  readonly #periods: Period[] = [];
  readonly #timeIndexes = new Map<string, number>();
  readonly #timeKind: TimeKind;
  #capacity = INITIAL_ROWS;
  #lastEntity = -1;
  #lastTime = -1;
  #rowCount = 0;
  #rowEntity = new Uint32Array(INITIAL_ROWS);
  #rowTime = new Uint32Array(INITIAL_ROWS);

  constructor(timeKind: TimeKind, columns: readonly ColumnSpec[]) {
    this.#timeKind = timeKind;
    this.#columns = columns.map((spec) =>
      spec.valueType === 'number'
        ? { spec, values: new Float64Array(INITIAL_ROWS) }
        : { codeByLabel: new Map(), codes: new Int32Array(INITIAL_ROWS), labels: [], spec },
    );
  }

  /** Index of the entity with this name, added if new. Its first code is the one that counts. */
  entityIndex(name: string, code?: string): number {
    // Rows usually come grouped by entity, and comparing with the last one beats a lookup.
    if (this.#entities[this.#lastEntity]?.name === name) return this.#lastEntity;
    let index = this.#entityIndexes.get(name);
    if (index === undefined) {
      const storedName = copyOf(name);
      const storedCode = code ? copyOf(code) : undefined;
      index =
        this.#entities.push(
          storedCode ? { code: storedCode, name: storedName } : { name: storedName },
        ) - 1;
      this.#entityIndexes.set(storedName, index);
    }
    this.#lastEntity = index;
    return index;
  }

  /** Index of the period with this label, added if new. `undefined` if the label can't be read. */
  timeIndex(label: string): number | undefined {
    // An entity's rows step through the periods in order, so the one after the last is likeliest.
    let index: number | undefined = this.#lastTime + 1;
    if (this.#periods[index]?.label !== label) index = this.#timeIndexes.get(label);
    if (index === undefined) {
      const period = readAxisLabel(copyOf(label), this.#timeKind);
      if (!period) return;
      index = this.#periods.push(period) - 1;
      this.#timeIndexes.set(period.label, index);
    }
    this.#lastTime = index;
    return index;
  }

  /** Begin a row. The setters below apply to it until the next one starts. */
  startRow(entityIndex: number, timeIndex: number): void {
    const row = this.#rowCount++;
    if (row === this.#capacity) this.#grow();
    this.#rowEntity[row] = entityIndex;
    this.#rowTime[row] = timeIndex;
    for (const column of this.#columns) {
      if ('values' in column) column.values[row] = Number.NaN;
      else column.codes[row] = NO_LABEL;
    }
  }

  /** Set a cell of the current row, in a column that holds numbers. */
  setNumber(columnIndex: number, value: number): void {
    const column = this.#columns[columnIndex];
    if (!column || !('values' in column)) {
      throw new TypeError(`Column ${columnIndex} is not numeric.`);
    }
    column.values[this.#rowCount - 1] = value;
  }

  /** Set a cell of the current row, in a column that holds text. */
  setText(columnIndex: number, value: string): void {
    const column = this.#columns[columnIndex];
    if (!column || 'values' in column) {
      throw new TypeError(`Column ${columnIndex} is not text.`);
    }
    let code = column.codeByLabel.get(value);
    if (code === undefined) {
      const label = copyOf(value);
      code = column.labels.push(label) - 1;
      column.codeByLabel.set(label, code);
    }
    column.codes[this.#rowCount - 1] = code;
  }

  /** Order the rows and give up the storage. The builder can't be used afterwards. */
  finish(): TableResult {
    const rowCount = this.#rowCount;
    const entityOrder = sortedIndexes(this.#entities, compareNames);
    const timeOrder = sortedIndexes(this.#periods, (a, b) => a.anchorDay - b.anchorDay);
    let rowEntity = new Uint32Array(moveBuffer(this.#rowEntity, rowCount));
    let rowTime = new Uint32Array(moveBuffer(this.#rowTime, rowCount));
    renumber(rowEntity, entityOrder);
    renumber(rowTime, timeOrder);

    const order = isOrdered(rowEntity, rowTime)
      ? undefined
      : bucketSort(bucketSort(undefined, rowTime, timeOrder.length), rowEntity, entityOrder.length);
    if (order) {
      rowEntity = rowEntity.map((_, row) => rowEntity[order[row] as number] as number);
      rowTime = rowTime.map((_, row) => rowTime[order[row] as number] as number);
    }

    const finalized = identifyEntities(this.#entities);
    const entities = entityOrder.map((index) => finalized[index] as TableEntity);
    const periods = timeOrder.map((index) => this.#periods[index] as Period);
    for (let row = 1; row < rowCount; row++) {
      if (rowEntity[row] !== rowEntity[row - 1] || rowTime[row] !== rowTime[row - 1]) continue;
      const entity = (entities[rowEntity[row] as number] as TableEntity).name;
      const time = (periods[rowTime[row] as number] as Period).label;
      return { ok: false, problem: { entity, kind: 'duplicate_row', time } };
    }

    return {
      ok: true,
      table: {
        columns: this.#columns.map((column) => finishColumn(column, rowCount, order)),
        entities,
        entityRows: bucketStarts(rowEntity, entities.length),
        rowCount,
        rowEntity,
        rowTime,
        timeAxis: { kind: this.#timeKind, periods },
      },
    };
  }

  #grow(): void {
    this.#capacity *= 2;
    this.#rowEntity = new Uint32Array(moveBuffer(this.#rowEntity, this.#capacity));
    this.#rowTime = new Uint32Array(moveBuffer(this.#rowTime, this.#capacity));
    for (const column of this.#columns) {
      if ('values' in column) {
        column.values = new Float64Array(moveBuffer(column.values, this.#capacity));
      } else {
        column.codes = new Int32Array(moveBuffer(column.codes, this.#capacity));
      }
    }
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * A string with storage of its own, for keeping part of a downloaded chunk. A slice may only point
 * into the chunk, and would hold all of it in memory for as long as the table lives.
 */
export function copyOf(text: string): string {
  return decoder.decode(encoder.encode(text));
}

/**
 * An array's buffer, moved to one that holds `length` items. Moving frees the old buffer at once; a
 * plain copy would leave it to the garbage collector, and a large load would hold several.
 */
function moveBuffer(
  array: Float64Array<ArrayBuffer> | Int32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
  length: number,
): ArrayBuffer {
  return array.buffer.transfer(length * array.BYTES_PER_ELEMENT);
}

function sortedIndexes<T>(items: readonly T[], compare: (a: T, b: T) => number): number[] {
  return [...items.keys()].sort((a, b) => compare(items[a] as T, items[b] as T));
}

/** Replace each index with its position in `order`, in place. */
function renumber(rows: Uint32Array, order: readonly number[]): void {
  const positions = new Uint32Array(order.length);
  for (const [position, index] of order.entries()) positions[index] = position;
  for (let row = 0; row < rows.length; row++) rows[row] = positions[rows[row] as number] as number;
}

function isOrdered(rowEntity: Uint32Array, rowTime: Uint32Array): boolean {
  for (let row = 1; row < rowEntity.length; row++) {
    const step = (rowEntity[row] as number) - (rowEntity[row - 1] as number);
    if (step < 0 || (step === 0 && (rowTime[row] as number) < (rowTime[row - 1] as number))) {
      return false;
    }
  }
  return true;
}

/**
 * Row numbers sorted by key, keeping the given order among equal keys. Sorting by time and then by
 * entity this way costs two passes, whatever the order was.
 */
function bucketSort(
  order: Uint32Array | undefined,
  keys: Uint32Array,
  keyCount: number,
): Uint32Array {
  const next = bucketStarts(keys, keyCount);
  const sorted = new Uint32Array(keys.length);
  for (let position = 0; position < keys.length; position++) {
    const row = order ? (order[position] as number) : position;
    const key = keys[row] as number;
    sorted[next[key] as number] = row;
    next[key] = (next[key] as number) + 1;
  }
  return sorted;
}

/** Where each key's rows begin once sorted, with the row count at the end. */
function bucketStarts(keys: Uint32Array, keyCount: number): Uint32Array {
  const starts = new Uint32Array(keyCount + 1);
  for (const key of keys) starts[key + 1] = (starts[key + 1] as number) + 1;
  for (let key = 0; key < keyCount; key++) {
    starts[key + 1] = (starts[key + 1] as number) + (starts[key] as number);
  }
  return starts;
}

/** A column cut to its rows, and put in order when they weren't. */
function finishColumn(
  column: ColumnStore,
  rowCount: number,
  order: Uint32Array | undefined,
): TableColumn {
  if ('values' in column) {
    const stored = new Float64Array(moveBuffer(column.values, rowCount));
    const values = order ? stored.map((_, row) => stored[order[row] as number] as number) : stored;
    return { ...column.spec, values };
  }
  const stored = new Int32Array(moveBuffer(column.codes, rowCount));
  const codes = order ? stored.map((_, row) => stored[order[row] as number] as number) : stored;
  return { ...column.spec, codes, labels: column.labels };
}
