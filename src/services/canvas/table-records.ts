/**
 * @fileoverview What the server remembers about each staged table: where its rows came from and who
 * is credited. Kept in tenant state beside the canvas, which holds only the rows.
 * @module services/canvas/table-records
 */

import type { ContextState } from '@cyanheads/mcp-ts-core';
import type { ColumnSchema } from '@cyanheads/mcp-ts-core/canvas';
import type { Annotation } from '../owid/annotations.js';
import type { Credit } from '../owid/credit.js';

const PREFIX = 'df-meta/';

/** The `get_data` arguments that chose a table's rows, as the caller gave them. */
export interface StageFilters {
  readonly columns?: readonly string[] | undefined;
  readonly entities?: readonly string[] | undefined;
  readonly from?: string | undefined;
  readonly latest_only?: boolean | undefined;
  readonly to?: string | undefined;
}

/** A column of a staged table, with what it means when it holds one of the dataset's. */
export interface RecordedColumn {
  /** Its name in SQL. */
  readonly column: string;
  readonly isProjection?: boolean;
  /** The dataset column it holds. Absent on the columns every table has. */
  readonly name?: string;
  readonly title?: string;
  readonly type: ColumnSchema['type'];
  readonly unit?: string;
}

/** Everything about a staged table except its rows and its expiry, which moves when it is read. */
export interface TableRecord {
  readonly annotations: readonly Annotation[];
  readonly columns: readonly RecordedColumn[];
  readonly createdAt: string;
  readonly credit: Credit;
  readonly dataset: string;
  readonly filters: StageFilters;
  readonly note?: string;
  readonly rowCount: number;
  readonly table: string;
  readonly title: string;
  readonly url: string;
}

/** The tables that have a record, whether or not they still exist. */
export async function listRecordedTables(state: ContextState): Promise<readonly string[]> {
  const tables: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await state.list(PREFIX, cursor === undefined ? {} : { cursor });
    tables.push(...page.items.map(({ key }) => key.slice(PREFIX.length)));
    cursor = page.cursor;
  } while (cursor !== undefined);
  return tables;
}

/** The records of the given tables. A table without one is missing from the result. */
export async function readRecords(
  state: ContextState,
  tables: readonly string[],
): Promise<ReadonlyMap<string, TableRecord>> {
  if (tables.length === 0) return new Map();
  const found = await state.getMany<TableRecord>(tables.map((table) => PREFIX + table));
  return new Map([...found.values()].map((record) => [record.table, record]));
}

/** Stores a record. It outlives the table, so whoever drops a table deletes its record too. */
export async function writeRecord(
  state: ContextState,
  record: TableRecord,
  ttlSeconds: number,
): Promise<void> {
  await state.set(PREFIX + record.table, record, { ttl: ttlSeconds });
}

/** Deletes the records of the given tables. */
export async function deleteRecords(state: ContextState, tables: readonly string[]): Promise<void> {
  if (tables.length > 0) await state.deleteMany(tables.map((table) => PREFIX + table));
}
