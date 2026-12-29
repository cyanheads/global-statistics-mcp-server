/**
 * @fileoverview Turns what the canvas throws at a query into one of the errors this server declares.
 * @module services/canvas/sql-failure
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  invalidSql,
  missingTable,
  queryOutOfMemory,
  resultTooLarge,
  sqlExecutionFailed,
  sqlNotAllowed,
  type TableColumns,
} from './canvas-errors.js';
import { isOverLimit } from './result-size.js';
import { describeExecutionError, describePrepareError } from './sql-problems.js';

/** What a query was, for an error to refer to. */
export interface FailedQuery {
  /** The most its result could take. */
  readonly resultBytes: number;
  readonly sql: string;
  /** The staged tables it reads. */
  readonly tables: readonly TableColumns[];
}

/**
 * The declared error for something wrong with a query, with the original as its cause. Anything
 * else, a cancelled query among them, is returned as it came.
 */
export function rewriteSqlError(
  error: unknown,
  { resultBytes, sql, tables }: FailedQuery,
): unknown {
  if (!(error instanceof McpError)) return error;
  const data = error.data ?? {};
  switch (data.reason) {
    case 'missing_table':
      return missingTable([String(data.tableName)], error);
    case 'canvas_not_found':
      return missingTable([], error);
    case 'invalid_sql':
      return invalidSql(describePrepareError(String(data.binderMessage), sql, tables), error);
    case 'sql_parse_error':
      return invalidSql(describePrepareError(engineMessage(error), sql, tables), error);
    case 'sql_execution_error':
      if (isOverLimit(engineMessage(error))) return resultTooLarge({ bytes: resultBytes }, error);
      return sqlExecutionFailed(describeExecutionError(engineMessage(error), sql), error);
    case 'denied_function':
      return sqlNotAllowed({ kind: 'function', name: nameIn(data.function, sql) }, error);
    case 'denied_function_in_plan':
      return sqlNotAllowed({ kind: 'function' }, error);
    case 'system_catalog_access':
      return sqlNotAllowed({ kind: 'catalog', name: String(data.catalog) }, error);
    case 'multi_statement':
      return sqlNotAllowed({ kind: 'not_select' }, error);
    case 'non_select_statement':
      // It has been parsed as one `SELECT` by now, so this is the engine failing to plan it.
      return invalidSql(
        {
          kind: 'other',
          literals: [],
          sentence: 'DuckDB could not plan this SELECT. Send a simpler one.',
        },
        error,
      );
    case 'plan_operator_not_allowed':
    case 'sql_read_only':
      return sqlNotAllowed({ kind: 'operation' }, error);
    case 'query_out_of_memory':
      return queryOutOfMemory(error);
  }
  return /^(?:Out of Memory Error|Failed to append: (?:could not|failed to) allocate)/.test(
    error.message,
  )
    ? queryOutOfMemory(error)
    : error;
}

/** The engine's own words, which the framework keeps on the cause and prefixes in its message. */
function engineMessage(error: McpError): string {
  return error.cause instanceof Error ? error.cause.message : error.message;
}

function nameIn(name: unknown, sql: string): string | undefined {
  return typeof name === 'string' && sql.toLowerCase().includes(name) ? name : undefined;
}
