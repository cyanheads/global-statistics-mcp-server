/**
 * @fileoverview Measures a query's result inside the engine as its rows are made, and fails the query
 * once they pass a limit, so that what is read into this process always fits.
 * @module services/canvas/result-size
 */

import { z } from '@cyanheads/mcp-ts-core';

/** What any cell takes, a missing value's too. */
const CELL_BYTES = 48;

/** What a byte of a value's text takes, which is copied and written several times on its way out. */
const TEXT_FACTOR = 8;

/** The same for a value that holds others, each of which becomes a value of its own. */
const NESTED_TEXT_FACTOR = 24;

/** A type whose values hold no others: a word or two, and perhaps a precision. */
const PLAIN_TYPE = /^(?!VARIANT$)[A-Z][A-Z0-9_ ]*(?:\([\d, ]+\))?$/;

/** What the engine's error says of a result that is over its limit. */
const OVER_LIMIT = /^Invalid Input Error: result of \d+ bytes$/;

/** A column of a result, by the name and type the engine gives it. */
export interface ResultColumn {
  readonly name: string;
  readonly type: string;
}

const describedSchema = z.array(
  z.object({ column_name: z.string(), column_type: z.string() }).transform(
    ({ column_name, column_type }): ResultColumn => ({
      name: column_name,
      type: column_type,
    }),
  ),
);

/** SQL that gives a row for each column of a `SELECT`, without running it. */
export function describingSql(sql: string): string {
  return `DESCRIBE ${sql}`;
}

/** @param rows - The answer to {@link describingSql}. */
export function readColumns(rows: readonly unknown[]): readonly ResultColumn[] {
  return describedSchema.parse(rows);
}

/**
 * SQL for the first rows of a `SELECT`, in its own order, which fails when they take too much. Its
 * columns are named by {@link columnKey}, since the names in a subquery have to differ.
 *
 * The rows are added up as they stream past, so the query runs once and stops where it is over. The
 * row limit isn't a constant, because the engine would join one to the query's own ORDER BY and then
 * could order equal rows differently.
 */
export function measuringSql(
  sql: string,
  columns: readonly ResultColumn[],
  max: { readonly bytes: number; readonly rows: number },
): string {
  const keys = columns.map((_, index) => columnKey(index)).join(', ');
  const cells = columns.reduce(
    (bytes, { name }) => bytes + CELL_BYTES + JSON.stringify(name).length,
    0,
  );
  const values = columns.map(({ type }, index) => bytesOf(columnKey(index), type)).join(', ');
  return `SELECT ${keys} FROM (
    SELECT *, sum(${cells} + coalesce(list_sum([${values}]), 0)) OVER (ROWS UNBOUNDED PRECEDING) AS bytes
    FROM (
      SELECT * FROM query('${sql.replaceAll("'", "''")}') AS result(${keys})
      LIMIT ${max.rows} + 0 * current_query_id()
    )
  )
  WHERE CASE WHEN bytes > ${max.bytes} THEN error('result of ' || bytes || ' bytes') ELSE true END`;
}

/** What {@link measuringSql} calls a column. */
export function columnKey(index: number): string {
  return `c${index}`;
}

/** Whether an engine message is the failure of a result over its limit. */
export function isOverLimit(message: string): boolean {
  return OVER_LIMIT.test(message);
}

/** SQL for what a value takes, by the length of its text. */
function bytesOf(key: string, type: string): string {
  const text = `strlen(${key}::VARCHAR)`;
  if (PLAIN_TYPE.test(type)) return `${TEXT_FACTOR} * ${text}`;
  // The text of a union leaves out its tag, which its JSON has.
  const tagged = type.includes('UNION(') ? ` + strlen(to_json(${key})::VARCHAR)` : '';
  return `${NESTED_TEXT_FACTOR} * (${text}${tagged})`;
}
