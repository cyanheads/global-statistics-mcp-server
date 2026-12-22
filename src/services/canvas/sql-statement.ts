/**
 * @fileoverview Reads which tables a SQL statement uses, from the engine's own parse of it, and
 * refuses anything but one plain `SELECT`.
 * @module services/canvas/sql-statement
 *
 * The canvas has its own read-only gate, which runs after this. This one is about what a caller here
 * may see, which is the tables it names and nothing else, and it finds out which those are, since the
 * credit depends on them.
 */

import { z } from '@cyanheads/mcp-ts-core';
import { invalidSql, sqlNotAllowed } from './canvas-errors.js';
import { isSystemName } from './column-names.js';
import { describeParserError } from './sql-problems.js';

/** Table functions that make rows out of their arguments alone. */
const PURE_TABLE_FUNCTIONS: ReadonlySet<string> = new Set(['generate_series', 'range', 'unnest']);

/**
 * Functions a `SELECT` can call that do something other than work on its values, by what they do.
 * Taken from the names `duckdb_functions()` lists in DuckDB 2.0.1; go through them again when the
 * engine is upgraded.
 */
const REFUSED_FUNCTIONS: ReadonlySet<string> = new Set(
  [
    // Change something in the engine.
    'nextval setval write_log',
    // Take SQL as text.
    'duckdb_format_sql json_deserialize_sql json_serialize_plan json_serialize_sql',
    // Read its settings, variables, sessions and internals.
    `current_connection_id current_query current_query_id current_role current_setting
     current_transaction_id current_user currval get_block_size getvariable index_key
     inet_client_addr inet_client_port inet_server_addr inet_server_port pg_conf_load_time
     pg_postmaster_start_time session_user stats txid_current user vector_type version`,
    // Read its catalogs.
    `col_description current_catalog current_database current_schema current_schemas
     has_any_column_privilege has_column_privilege has_database_privilege
     has_foreign_data_wrapper_privilege has_function_privilege has_language_privilege
     has_schema_privilege has_sequence_privilege has_server_privilege has_table_privilege
     has_tablespace_privilege in_search_path obj_description pg_collation_is_visible
     pg_conversion_is_visible pg_function_is_visible pg_get_constraintdef pg_get_viewdef pg_has_role
     pg_is_other_temp_schema pg_my_temp_schema pg_opclass_is_visible pg_operator_is_visible
     pg_opfamily_is_visible pg_table_is_visible pg_ts_config_is_visible pg_ts_dict_is_visible
     pg_ts_parser_is_visible pg_ts_template_is_visible pg_type_is_visible shobj_description`,
    // Wait.
    'pg_sleep sleep_ms',
  ].flatMap((names) => names.split(/\s+/)),
);

/** The kinds of query a `SELECT` is made of. A `WITH` can also hold a `DELETE` or an `INSERT`. */
const SELECTING_NODES: ReadonlySet<string> = new Set([
  'CTE_NODE',
  'RECURSIVE_CTE_NODE',
  'SELECT_NODE',
  'SET_OPERATION_NODE',
]);

/** The database and schema that staged tables are in. */
const OWN_QUALIFIERS: ReadonlySet<string> = new Set(['main', 'memory']);

/** What `json_serialize_sql` returns. */
const parsedSqlSchema = z.discriminatedUnion('error', [
  z.object({ error: z.literal(true), error_message: z.string(), error_type: z.string() }),
  z.object({
    error: z.literal(false),
    statements: z.array(z.object({ named_param_map: z.array(z.unknown()), node: z.unknown() })),
  }),
]);

/**
 * SQL that parses the given SQL, giving JSON for {@link readTableNames} in its one column.
 *
 * @throws {McpError} `invalid_sql` for a null character, which would end the SQL early.
 */
export function parsingSql(sql: string): string {
  if (sql.includes('\0')) {
    throw invalidSql({
      kind: 'other',
      literals: [],
      sentence: 'The SQL holds a null character. Remove it.',
    });
  }
  return `SELECT json_serialize_sql('${sql.replaceAll("'", "''")}') AS parsed`;
}

/**
 * The names of the tables a statement reads, wherever it does, each once and as it is written.
 * A common table expression is not one of them, unless the statement also reads a table it hides.
 *
 * @param parsed - The answer to {@link parsingSql}.
 * @throws {McpError} `sql_not_allowed` or `invalid_sql`.
 */
export function readTableNames(parsed: string, sql: string): readonly string[] {
  const result = parsedSqlSchema.parse(JSON.parse(parsed));
  if (result.error) {
    // The serializer takes a `SELECT` only, and reports anything else that parses this way.
    if (result.error_type !== 'parser') {
      // A `PIVOT` without its values is one of these: the engine makes several statements of it.
      const kind = /\bpivot\b/i.test(sql) ? 'pivot' : 'not_select';
      throw sqlNotAllowed({ kind }, result);
    }
    throw invalidSql(describeParserError(result.error_message, sql), result);
  }
  const [statement] = result.statements;
  if (!statement || result.statements.length > 1) {
    throw sqlNotAllowed({ count: result.statements.length, kind: 'statement_count' });
  }
  const names = new Set<string>();
  collectTables(statement.node, new Set(), names);
  if (statement.named_param_map.length > 0) {
    throw invalidSql({
      kind: 'other',
      literals: ['?', '$1'],
      sentence: 'Placeholders such as ? and $1 have no value here. Write the values into the SQL.',
    });
  }
  return [...names];
}

type ParseNode = Readonly<Record<string, unknown>>;

/** @param hidden - Lowercased names that mean a common table expression at this point. */
function collectTables(node: unknown, hidden: ReadonlySet<string>, names: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectTables(item, hidden, names);
    return;
  }
  if (!isNode(node)) return;
  checkFunction(node);
  if (
    typeof node.type === 'string' &&
    /_NODE$/.test(node.type) &&
    !SELECTING_NODES.has(node.type)
  ) {
    throw sqlNotAllowed({ kind: 'not_select' });
  }
  switch (node.type) {
    case 'BASE_TABLE':
      addTable(node, hidden, names);
      break;
    case 'SHOW_REF':
      throw sqlNotAllowed({ kind: 'show' });
  }

  let visible = hidden;
  for (const { key, value } of definitionsOf(node)) {
    // An expression sees those before it. By its own name it reads the table it goes on to hide.
    collectTables(value, visible, names);
    visible = new Set(visible).add(key.toLowerCase());
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === 'cte_map') continue;
    // Only the repeated half of a recursive expression refers to itself.
    const isRepeated = node.type === 'RECURSIVE_CTE_NODE' && key === 'right';
    const inner = isRepeated ? new Set(visible).add(String(node.cte_name).toLowerCase()) : visible;
    collectTables(child, inner, names);
  }
}

function addTable(node: ParseNode, hidden: ReadonlySet<string>, names: Set<string>): void {
  const name = String(node.table_name);
  const qualifiers = [node.catalog_name, node.schema_name].filter(
    (part): part is string => typeof part === 'string' && part !== '',
  );
  const written = [...qualifiers, name].join('.');
  if (qualifiers.length === 0 && hidden.has(name.toLowerCase())) return;
  if (isSystemName(name) || qualifiers.some(isSystemName)) {
    throw sqlNotAllowed({ kind: 'catalog', name: written });
  }
  // The engine reads a name with these characters as a path or an address.
  if (/[./\\:]/.test(name) || !qualifiers.every((part) => OWN_QUALIFIERS.has(part.toLowerCase()))) {
    throw sqlNotAllowed({ kind: 'file', name: written });
  }
  names.add(name);
}

function checkFunction(node: ParseNode): void {
  const called = node.type === 'TABLE_FUNCTION' ? node.function : node;
  if (!isNode(called) || typeof called.function_name !== 'string') return;
  const name = called.function_name;
  const isRefused =
    called === node
      ? REFUSED_FUNCTIONS.has(name.toLowerCase())
      : !PURE_TABLE_FUNCTIONS.has(name.toLowerCase());
  if (isRefused) throw sqlNotAllowed({ kind: 'function', name });
}

function definitionsOf(node: ParseNode): readonly { key: string; value: unknown }[] {
  const map = isNode(node.cte_map) ? node.cte_map.map : undefined;
  return Array.isArray(map) ? map : [];
}

function isNode(value: unknown): value is ParseNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
