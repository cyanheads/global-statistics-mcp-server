/**
 * @fileoverview Builds every error that staging and SQL can end in. Messages are this server's own:
 * they may quote the caller's SQL and list a table's columns, and never repeat the engine's text,
 * which can name host paths, settings and other callers' tables. The engine's error goes in `cause`,
 * which stays in the log.
 * @module services/canvas/canvas-errors
 */

import {
  databaseError,
  internalError,
  McpError,
  notFound,
  rateLimited,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';

/**
 * The recovery text of each reason. A tool that declares one of these in its `errors[]` uses the
 * same text, so a failure reads alike wherever it is raised.
 */
export const CANVAS_RECOVERY = {
  invalid_sql:
    "Fix the part this message names; globalstats_dataframe_describe lists each table's columns.",
  missing_table:
    'Stage the dataset again with globalstats_get_data and stage set to true, then use the table name it returns.',
  query_out_of_memory: 'Filter or aggregate before joining, and avoid joins without a key.',
  query_timeout: 'Filter or aggregate before joining, and avoid joins without a key.',
  result_too_large: 'Select fewer or shorter columns, aggregate the rows, or lower limit.',
  sql_busy: 'Repeat the same call in a few seconds.',
  sql_execution_error: 'Use TRY_CAST, or filter out the rows that cannot be converted.',
  sql_not_allowed:
    'Send one read-only SELECT that names only tables returned by globalstats_get_data.',
  stage_budget_exceeded:
    'Narrow entities, from or to and stage again, or read the rows by paging with offset. A table unread for 10 minutes makes room for new ones, so the same call can also work later.',
  staging_failed: 'Read the rows by paging with offset, or repeat the call to try staging again.',
  table_required: 'Pass the table name that globalstats_get_data returned.',
} as const;

/** `data.reason` of the errors a tool declares. */
export type CanvasErrorReason = keyof typeof CANVAS_RECOVERY;

/** A table with the columns a caller can name. */
export interface TableColumns {
  readonly columns: readonly string[];
  readonly table: string;
}

/** Why SQL is refused before it runs. */
export type SqlRefusal =
  | { readonly kind: 'catalog'; readonly name: string }
  | { readonly kind: 'file'; readonly name: string }
  /** `name` is absent when the engine doesn't say which function it was. */
  | { readonly kind: 'function'; readonly name?: string | undefined }
  | { readonly kind: 'not_select' }
  | { readonly kind: 'operation' }
  /** One that lists no values, so that the engine has to read the table to find its columns. */
  | { readonly kind: 'pivot' }
  /** `DESCRIBE`, `SHOW` or `SUMMARIZE`, which the engine reads as a `SELECT`. */
  | { readonly kind: 'show' }
  | { readonly count: number; readonly kind: 'statement_count' };

/** What the engine finds wrong with a `SELECT`. Names are quoted from the caller's SQL. */
export type SqlProblem =
  | {
      readonly column: string;
      readonly kind: 'unknown_column';
      readonly tables: readonly TableColumns[];
    }
  | { readonly kind: 'other'; readonly literals: readonly string[]; readonly sentence: string };

/** @param tables - Names as the caller wrote them. Empty when nothing is staged at all. */
export function missingTable(tables: readonly string[], cause?: unknown): McpError {
  const names = tables.join(', ');
  const message =
    tables.length === 0
      ? 'No table is staged. A table is dropped after an hour unread, or sooner to make room for another.'
      : `No table named ${names} is staged. It was never created, or it was dropped after an hour unread, or sooner to make room for another.`;
  return notFound(message, declared('missing_table', { tables }), { cause, literals: tables });
}

/** The caller shares its canvas with others, so it can't be shown everything on it. */
export function tableRequired(): McpError {
  return validationError(
    'Callers of this server share one space for tables, so they can only be described by name.',
    declared('table_required'),
  );
}

/** SQL that isn't one plain `SELECT` over staged tables. */
export function sqlNotAllowed(refusal: SqlRefusal, cause?: unknown): McpError {
  const name = 'name' in refusal ? refusal.name : undefined;
  return validationError(describeRefusal(refusal), declared('sql_not_allowed', { refusal }), {
    cause,
    literals: name === undefined ? [] : [name],
  });
}

/** A `SELECT` the engine can't make sense of. */
export function invalidSql(problem: SqlProblem, cause?: unknown): McpError {
  if (problem.kind === 'other') {
    const { literals, sentence } = problem;
    return validationError(sentence, declared('invalid_sql'), { cause, literals });
  }
  const { column, tables } = problem;
  const known =
    tables.length === 0
      ? 'The SQL reads no staged table.'
      : tables.map(({ columns, table }) => `${table} has ${columns.join(', ')}.`).join(' ');
  return validationError(
    `There is no column ${column}. ${known}`,
    declared('invalid_sql', { column, tables }),
    { cause, literals: [column, ...tables.flatMap(({ columns, table }) => [table, ...columns])] },
  );
}

/** A `SELECT` that is valid and fails on the values it reads. @param sentence - What failed. */
export function sqlExecutionFailed(
  { literals, sentence }: { readonly literals: readonly string[]; readonly sentence: string },
  cause?: unknown,
): McpError {
  return validationError(sentence, declared('sql_execution_error'), { cause, literals });
}

/** The query ran out of time. Never used for a call the caller cancelled. */
export function queryTimedOut(limitMs: number, cause?: unknown): McpError {
  return timeout(
    `The query did not finish within ${limitMs / 1000} seconds.`,
    declared('query_timeout'),
    { cause },
  );
}

/** The query needed more memory than one may use. */
export function queryOutOfMemory(cause?: unknown): McpError {
  return databaseError(
    'The query needs more memory than one query may use.',
    declared('query_out_of_memory'),
    {
      cause,
    },
  );
}

/** The result is over one of its limits, so none of it was read. */
export function resultTooLarge(
  limit: { readonly bytes: number } | { readonly columns: number },
  cause?: unknown,
): McpError {
  const [message, fields] =
    'bytes' in limit
      ? [
          `The result would take more than ${limit.bytes / 1_000_000} MB of memory, the most one result may take. Every cell counts, long text and nested values most.`,
          { limitBytes: limit.bytes },
        ]
      : [
          `The result has more than ${limit.columns.toLocaleString('en-US')} columns, the most one may have.`,
          { limitColumns: limit.columns },
        ];
  return validationError(message, declared('result_too_large', fields), { cause });
}

/** The query got no turn, or got one too late, or too many were waiting for it to join them. */
export function sqlBusy(cause: unknown): McpError {
  return rateLimited(
    'Other queries are running, and this one did not get its turn in time.',
    declared('sql_busy', { retryable: true }),
    { cause },
  );
}

/** The rows fit only if a table in use were dropped. All figures are rows. */
export function stageBudgetExceeded(rows: {
  readonly inUse: number;
  readonly limit: number;
  readonly needed: number;
}): McpError {
  const { inUse, limit, needed } = rows;
  const count = (value: number) => value.toLocaleString('en-US');
  return rateLimited(
    `These ${count(needed)} rows do not fit beside the ${count(inUse)} in tables now in use. At most ${count(limit)} rows can be staged at once.`,
    declared('stage_budget_exceeded', { ...rows, retryable: true }),
  );
}

/** The table could not be created or its source recorded. Nothing of it is left. */
export function stagingFailed(cause: unknown): McpError {
  return serviceUnavailable(
    'The rows could not be loaded into a table.',
    declared('staging_failed', { retryable: true }),
    { cause },
  );
}

/** A fault that is not the caller's, and that no reason describes. */
export function canvasFailed(cause: unknown): McpError {
  return internalError(
    'The staged tables could not be read because of a fault in this server.',
    undefined,
    { cause },
  );
}

/**
 * Whether this module built an error. The canvas has reasons of the same names, with messages that
 * hold the engine's text, so the recovery text is what tells them apart.
 */
export function isCanvasError(error: unknown): error is McpError {
  if (!(error instanceof McpError)) return false;
  const recovery = error.data?.recovery as { readonly hint?: unknown } | undefined;
  return Object.values<unknown>(CANVAS_RECOVERY).includes(recovery?.hint);
}

function describeRefusal(refusal: SqlRefusal): string {
  switch (refusal.kind) {
    case 'catalog':
      return `${refusal.name} belongs to the engine's own catalog, which can't be read here.`;
    case 'file':
      return `${refusal.name} is not a staged table. Files and addresses can't be read here.`;
    case 'function':
      return refusal.name === undefined
        ? 'The SQL calls a function that is not available here.'
        : `The function ${refusal.name} is not available here.`;
    case 'not_select':
      return 'This is not a SELECT. Nothing else can be run here.';
    case 'operation':
      return 'The SQL uses a function or an operation that is not available here, such as range() over a column.';
    case 'pivot':
      return 'PIVOT needs its values listed and a SELECT around it, such as SELECT * FROM (PIVOT my_table ON year IN (2000, 2020) USING max(my_column) GROUP BY entity).';
    case 'show':
      return "DESCRIBE, SHOW and SUMMARIZE are not available here. globalstats_dataframe_describe lists a table's columns.";
    case 'statement_count':
      return refusal.count === 0
        ? 'The SQL holds no statement.'
        : `The SQL holds ${refusal.count} statements, and one call runs one.`;
  }
}

function declared(reason: CanvasErrorReason, fields: Record<string, unknown> = {}) {
  return { ...fields, reason, recovery: { hint: CANVAS_RECOVERY[reason] } };
}
