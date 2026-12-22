/**
 * @fileoverview Tests for what a statement may do and which tables it is known to read. The refusals
 * and the credit both depend on finding every table, function and write, wherever it stands.
 * @module tests/integration/sql-statement.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CANVAS_RECOVERY } from '@/services/canvas/canvas-errors.js';
import { buildTable, numberColumn } from '../helpers/build-table.js';
import { expectOwnSqlError, failureOf, openCanvas } from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

failOnUnhandledRejections();

// Nothing here changes a table, so the tests share these two.
const caller = openCanvas({}, afterAll).caller();
let life: string;
let gdp: string;

beforeAll(async () => {
  const lifeTable = buildTable(
    [numberColumn('life')],
    [
      ['France', '2000', 79],
      ['France', '2001', 80],
      ['Kenya', '2000', 52],
    ],
  );
  const gdpTable = buildTable(
    [numberColumn('gdp')],
    [
      ['France', '2000', 30_000],
      ['Peru', '2000', 5000],
    ],
  );
  life = (await caller.stage(lifeTable)).name;
  gdp = (await caller.stage(gdpTable)).name;
});

/** SQL written with `{life}` and `{gdp}` for the tables’ names, and `{lower(life)}` in lower case. */
const withNames = (sql: string): string =>
  sql
    .replaceAll('{life}', life)
    .replaceAll('{gdp}', gdp)
    .replaceAll('{lower(life)}', life.toLowerCase());

describe('the tables a statement reads', () => {
  const read = async (sql: string) => {
    const { rows, sources } = await caller.query(withNames(sql));
    const names: Record<string, string> = { [gdp]: 'gdp', [life]: 'life' };
    return { rows, tables: sources.map(({ table }) => names[table] ?? table).sort() };
  };

  it.each<[where: string, sql: string, tables: string[]]>([
    ['after FROM', 'SELECT * FROM {life}', ['life']],
    ['in a join', 'SELECT * FROM {life} JOIN {gdp} USING (code, year)', ['gdp', 'life']],
    ['after a comma', 'SELECT 1 FROM {life}, {gdp}', ['gdp', 'life']],
    [
      'in an ASOF join',
      'SELECT 1 FROM {life} l ASOF JOIN {gdp} g ON l.code = g.code AND l.year >= g.year',
      ['gdp', 'life'],
    ],
    [
      'in a subquery of WHERE',
      'SELECT * FROM {life} WHERE code IN (SELECT code FROM {gdp})',
      ['gdp', 'life'],
    ],
    [
      'in a correlated EXISTS',
      'SELECT * FROM {life} l WHERE NOT EXISTS (FROM {gdp} g WHERE g.code = l.code)',
      ['gdp', 'life'],
    ],
    ['in a subquery of SELECT', 'SELECT (SELECT max(gdp) FROM {gdp}) FROM {life}', ['gdp', 'life']],
    [
      'in a subquery of HAVING',
      'SELECT code FROM {life} GROUP BY code HAVING count(*) > (SELECT count(*) - 1 FROM {gdp})',
      ['gdp', 'life'],
    ],
    [
      'in a subquery of ORDER BY',
      'SELECT code FROM {life} ORDER BY (SELECT min(gdp) FROM {gdp})',
      ['gdp', 'life'],
    ],
    [
      'in a subquery of LIMIT',
      'SELECT code FROM {life} LIMIT (SELECT count(*) FROM {gdp})',
      ['gdp', 'life'],
    ],
    ['in a subquery of FROM', 'SELECT * FROM (SELECT * FROM (SELECT * FROM {gdp}))', ['gdp']],
    [
      'in a LATERAL subquery',
      'SELECT * FROM {life} l, LATERAL (SELECT gdp FROM {gdp} g WHERE g.code = l.code)',
      ['gdp', 'life'],
    ],
    ['in a CTE', 'WITH x AS (SELECT * FROM {gdp}) SELECT * FROM x', ['gdp']],
    [
      'in a CTE that is not used',
      'WITH x AS (SELECT * FROM {gdp}) SELECT * FROM {life}',
      ['gdp', 'life'],
    ],
    [
      'in a CTE of a CTE',
      'WITH x AS (WITH y AS (FROM {gdp}) FROM y), z AS (FROM x) SELECT * FROM z',
      ['gdp'],
    ],
    ['in a CTE of a subquery', 'SELECT * FROM (WITH x AS (FROM {gdp}) FROM x)', ['gdp']],
    [
      'in both halves of a recursive CTE',
      'WITH RECURSIVE t AS (SELECT min(year) y FROM {life} UNION ALL SELECT y + 1 FROM t WHERE y < (SELECT max(year) + 2 FROM {gdp})) SELECT * FROM t',
      ['gdp', 'life'],
    ],
    [
      'on each side of a UNION',
      'SELECT code FROM {life} UNION ALL SELECT code FROM {gdp}',
      ['gdp', 'life'],
    ],
    [
      'on each side of an EXCEPT',
      '(SELECT code FROM {life}) EXCEPT (SELECT code FROM {gdp})',
      ['gdp', 'life'],
    ],
    [
      'in a PIVOT',
      'SELECT * FROM (PIVOT {life} ON year IN (2000, 2001) USING sum(life) GROUP BY entity)',
      ['life'],
    ],
    [
      'beside a series',
      'SELECT * FROM range(2000, 2003) s(year) LEFT JOIN {life} USING (year)',
      ['life'],
    ],
    [
      'under a window',
      'SELECT * FROM {life} QUALIFY row_number() OVER (PARTITION BY code ORDER BY year DESC) = 1',
      ['life'],
    ],
    ['twice, listed once', 'SELECT * FROM {life} a JOIN {life} b USING (code)', ['life']],
    ['without SELECT', 'FROM {life}', ['life']],
    ['after TABLE', 'TABLE {life}', ['life']],
    ['in quotes', 'SELECT * FROM "{life}"', ['life']],
    ['in lower case', 'SELECT * FROM {lower(life)}', ['life']],
    ['in two cases', 'SELECT * FROM {lower(life)} a JOIN {life} b USING (code)', ['life']],
    ['with its schema', 'SELECT * FROM main.{life}', ['life']],
    ['with its database', 'SELECT * FROM memory.main.{life}', ['life']],
    ['before a semicolon', 'SELECT * FROM {life};', ['life']],
    ['before a semicolon and a comment', 'SELECT * FROM {life}; -- the end', ['life']],
  ])('are found %s', async (_, sql, tables) => {
    expect((await read(sql)).tables).toEqual(tables);
  });

  it.each<[where: string, sql: string, tables: string[]]>([
    ['a string', "SELECT '{gdp}' FROM {life}", ['life']],
    ['a line comment', 'SELECT 1 FROM {life} -- {gdp}', ['life']],
    ['a block comment', 'SELECT /* FROM {gdp} */ 1 FROM {life}', ['life']],
    ['a column’s alias', 'SELECT 1 AS {gdp} FROM {life}', ['life']],
    ['a table’s alias', 'SELECT {gdp}.life FROM {life} AS {gdp}', ['life']],
    ['nothing', 'SELECT 1', []],
    ['nothing but a series', 'SELECT * FROM generate_series(1, 3), unnest([1, 2])', []],
  ])('are not looked for in %s', async (_, sql, tables) => {
    expect((await read(sql)).tables).toEqual(tables);
  });

  // The rows show which of the two the engine took the name for.
  it.each<[where: string, sql: string, tables: string[], rows: object[]]>([
    ['everywhere', 'WITH {gdp} AS (SELECT 1 q) SELECT q FROM {gdp}', [], [{ q: 1 }]],
    ['in another case', 'WITH {life} AS (SELECT 1 q) SELECT q FROM {lower(life)}', [], [{ q: 1 }]],
    [
      'beside another table',
      'WITH {gdp} AS (SELECT 1 q) SELECT q, life FROM {gdp}, {life} WHERE life > 79',
      ['life'],
      [{ life: 80, q: 1 }],
    ],
    [
      'in a subquery only',
      'SELECT gdp FROM {gdp} WHERE gdp > (WITH {gdp} AS (SELECT 6000 q) SELECT q FROM {gdp})',
      ['gdp'],
      [{ gdp: 30_000 }],
    ],
    [
      'and reads the table itself',
      'WITH {life} AS (SELECT life FROM {life} WHERE life < 60) SELECT life FROM {life}',
      ['life'],
      [{ life: 52 }],
    ],
    [
      'after an earlier one has read the table',
      'WITH x AS (SELECT max(gdp) g FROM {gdp}), {gdp} AS (SELECT 1 q) SELECT g, q FROM x, {gdp}',
      ['gdp'],
      [{ g: 30_000, q: 1 }],
    ],
    [
      'but not under the schema’s name',
      'WITH {life} AS (SELECT 1 life) SELECT max(life) top FROM main.{life}',
      ['life'],
      [{ top: 80 }],
    ],
    [
      'and repeats itself',
      'WITH RECURSIVE {gdp} AS (SELECT 1 y UNION ALL SELECT y + 1 FROM {gdp} WHERE y < 3) SELECT max(y) y FROM {gdp}',
      [],
      [{ y: 3 }],
    ],
  ])('do not include one whose name a CTE takes %s', async (_, sql, tables, rows) => {
    expect(await read(sql)).toEqual({ rows, tables });
  });

  it('are listed in the order the SQL names them', async () => {
    const order = async (sql: string) =>
      (await caller.query(withNames(sql))).sources.map(({ table }) => table);
    expect(await order('SELECT 1 FROM {life}, {gdp}')).toEqual([life, gdp]);
    expect(await order('SELECT 1 FROM {gdp}, {life}')).toEqual([gdp, life]);
  });
});

describe('a statement that is refused', () => {
  const FILE = '/etc/hosts';
  const refused = 'sql_not_allowed';
  type Kinds = Readonly<Record<string, readonly string[]>>;

  /** Each kind of statement, with every way of writing it. */
  const NOT_ALLOWED: Kinds = {
    'a write to a table': [
      'DROP TABLE {life}',
      'INSERT INTO {life} SELECT * FROM {life}',
      'UPDATE {life} SET year = 1',
      'DELETE FROM {life}',
      'TRUNCATE {life}',
      'MERGE INTO {life} USING {gdp} USING (code) WHEN MATCHED THEN DELETE',
      'ALTER TABLE {life} RENAME TO other',
      'ALTER TABLE {life} ADD COLUMN x INT',
    ],
    'something new in the engine': [
      'CREATE TABLE x AS SELECT 1',
      'CREATE TEMP TABLE x AS SELECT 1',
      'CREATE VIEW x AS SELECT 1',
      'CREATE MACRO f() AS TABLE SELECT 1',
      'CREATE SEQUENCE s',
      "SELECT nextval('s')",
      "SELECT write_log('x')",
    ],
    'a write to a file': [
      "COPY {life} TO '/tmp/x.csv'",
      "COPY (SELECT 1) TO '/tmp/x.csv'",
      "EXPORT DATABASE '/tmp/x'",
    ],
    'a write inside WITH': [
      'WITH x AS (DELETE FROM {life} RETURNING *) SELECT * FROM x',
      'WITH x AS (INSERT INTO {life} SELECT * FROM {life} RETURNING *) SELECT * FROM x',
      'WITH x AS (UPDATE {life} SET year = 1 RETURNING *) SELECT 1',
      'SELECT * FROM (WITH x AS (DELETE FROM {life} RETURNING *) SELECT * FROM x)',
    ],
    'more than one statement, or none': [
      'SELECT 1; SELECT 2',
      'SELECT 1; DROP TABLE {life}',
      'SELECT 1 /* ; */; DROP TABLE {life} --',
      '',
      '   ',
      '-- SELECT 1',
    ],
    'a change to the engine': [
      "SET memory_limit = '9GB'",
      'RESET memory_limit',
      'SET VARIABLE a = 1',
      'PRAGMA database_list',
      "PRAGMA table_info('{life}')",
      "ATTACH '/tmp/x.db'",
      'USE memory',
      'INSTALL httpfs',
      'LOAD httpfs',
      'CHECKPOINT',
      'VACUUM',
      'BEGIN',
      'CALL duckdb_tables()',
      'SELECT * FROM checkpoint()',
      'FROM enable_logging()',
    ],
    'a statement about a statement': [
      'EXPLAIN SELECT 1',
      'EXPLAIN ANALYZE SELECT 1',
      'PREPARE x AS SELECT 1',
      'EXECUTE x',
    ],
    'a file': [
      `SELECT * FROM '${FILE}'`,
      "SELECT * FROM 'x.csv'",
      'SELECT * FROM "x.parquet"',
      `SELECT * FROM read_csv('${FILE}')`,
      `SELECT * FROM "read_csv"('${FILE}')`,
      `SELECT * FROM READ_TEXT('${FILE}')`,
      `SELECT * FROM main.read_text('${FILE}')`,
      `SELECT * FROM system.main.read_blob('${FILE}')`,
      `SELECT * FROM {life} WHERE EXISTS (FROM read_json('${FILE}'))`,
      `WITH x AS (FROM read_text('${FILE}')) SELECT 1`,
      "SELECT * FROM glob('/*')",
      "SELECT * FROM sniff_csv('x')",
      "SELECT * FROM parquet_scan('x')",
      "FROM read_duckdb('x.db')",
    ],
    'an address': [
      "SELECT * FROM 'https://example.com/x.csv'",
      "SELECT * FROM 's3://bucket/x.parquet'",
      "SELECT * FROM read_csv('https://example.com/x.csv')",
    ],
    'SHOW, DESCRIBE or SUMMARIZE': [
      'SHOW TABLES',
      'SHOW ALL TABLES',
      'SHOW DATABASES',
      'SHOW memory_limit',
      'SELECT * FROM (SHOW TABLES)',
      'WITH x AS (SHOW TABLES) SELECT * FROM x',
      'SELECT (SELECT count(*) FROM (SHOW ALL TABLES))',
      'DESCRIBE',
      'DESCRIBE {life}',
      'FROM (DESCRIBE {life})',
      'SUMMARIZE {life}',
      'SELECT * FROM (SUMMARIZE {life})',
    ],
    'a catalog': [
      'SELECT * FROM information_schema.tables',
      'SELECT * FROM "information_schema"."tables"',
      'SELECT * FROM memory.information_schema.tables',
      'SELECT * FROM duckdb_tables',
      'SELECT * FROM duckdb_tables()',
      'SELECT * FROM "duckdb_settings"()',
      'SELECT * FROM "duckdb_secrets"()',
      'SELECT * FROM {life} WHERE EXISTS (FROM duckdb_columns())',
      'SELECT * FROM sqlite_master',
      'SELECT * FROM system.main.sqlite_master',
      'SELECT * FROM pg_catalog.pg_class',
      'SELECT * FROM pg_tables',
      'SELECT * FROM pg_timezone_names()',
      "SELECT * FROM pragma_table_info('{life}')",
      'SELECT * FROM "pragma_version"()',
      'SELECT pg_get_viewdef(1)',
      'SELECT life AS duckdb_tables FROM {life}',
    ],
    'a setting': [
      "SELECT current_setting('memory_limit')",
      `SELECT "current_setting"('temp_directory')`,
      'SELECT current_schemas(true)',
      'SELECT current_schema',
      "SELECT in_search_path('a', 'b')",
      "FROM which_secret('a', 'b')",
    ],
    'SQL in a text': [
      "SELECT json_serialize_plan('SELECT 1')",
      "SELECT json_serialize_sql('SELECT 1')",
      "SELECT json_deserialize_sql('{}')",
      "SELECT duckdb_format_sql('SELECT 1')",
      `SELECT "JSON_Serialize_Plan"('SELECT 1')`,
      "SELECT main.json_serialize_plan('SELECT 1')",
      "SELECT ('SELECT 1').json_serialize_plan()",
      'SELECT json_serialize_plan(entity) FROM {life}',
      "SELECT 1 FROM {life} WHERE json_valid(json_serialize_plan('SELECT 1'))",
      "WITH x AS (SELECT json_serialize_plan('SELECT 1')) SELECT 1",
      "SELECT list_transform(['SELECT 1'], lambda x: json_serialize_plan(x))",
      "SELECT entity FROM {life} GROUP BY ALL HAVING max(json_serialize_plan('SELECT 1')) > ''",
      "SELECT row_number() OVER (ORDER BY json_serialize_plan('SELECT 1')) FROM {life}",
    ],
    'the engine and its other callers': [
      "SELECT getvariable('x')",
      'SELECT version()',
      'SELECT current_database()',
      'SELECT current_query()',
      'SELECT current_query_id()',
      'SELECT current_connection_id()',
      'SELECT current_transaction_id()',
      'SELECT txid_current()',
      'SELECT current_user()',
      'SELECT stats(life) FROM {life}',
      'SELECT vector_type(life) FROM {life}',
      "SELECT has_table_privilege('x', 'SELECT')",
      "SELECT pg_table_is_visible('x')",
      'SELECT pg_postmaster_start_time()',
      'SELECT inet_server_addr()',
    ],
    'a wait': ['SELECT sleep_ms(1)', 'SELECT pg_sleep(0)', 'SELECT sleep_ms(year) FROM {life}'],
    'a table by way of a function': [
      "SELECT * FROM query('SELECT 1')",
      "SELECT * FROM query('SELECT * FROM {life}')",
      "SELECT * FROM query_table('{life}')",
      "SELECT * FROM query_table(['{life}'])",
      "SELECT * FROM json_execute_serialized_sql(json_serialize_sql('SELECT 1'))",
      "SELECT * FROM seq_scan('{life}')",
      "SELECT * FROM histogram('{life}', 'year')",
      'FROM summary((FROM {life}))',
      'FROM arrow_scan(1, 2, 3)',
    ],
    'another function that makes rows': [
      'FROM repeat(1, 3)',
      'FROM test_all_types()',
      "FROM sql_auto_complete('SEL')",
      'SELECT * FROM {life} t, range(t.year)',
    ],
    'a table in another place': [
      'SELECT * FROM temp.x',
      'SELECT * FROM other.{life}',
      'SELECT * FROM other.main.{life}',
    ],
    'a PIVOT that has to read the table twice': ['PIVOT {life} ON kind USING count(*)'],
  };

  /** Refused because the engine can't read them, which is as good. */
  const NOT_VALID: Kinds = {
    'a write inside FROM': ['SELECT * FROM (DELETE FROM {life} RETURNING *)'],
    'a function there isn’t': ["SELECT getenv('HOME')", "SELECT which_secret('a', 'b')"],
  };

  const cases = (kinds: Kinds, reason: keyof typeof CANVAS_RECOVERY) =>
    Object.entries(kinds).flatMap(([kind, statements]) =>
      statements.map((sql) => [kind, sql, reason] as const),
    );

  it.each([...cases(NOT_ALLOWED, refused), ...cases(NOT_VALID, 'invalid_sql')])(
    'holds %s: %s',
    async (_, sql, reason) => {
      const error = await failureOf(caller.query(withNames(sql)));
      expect(error.data).toMatchObject({ reason, recovery: { hint: CANVAS_RECOVERY[reason] } });
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expectOwnSqlError(error);
    },
  );

  it('has changed nothing', async () => {
    expect(await caller.heldTables()).toEqual([life, gdp].sort());
    expect(await caller.rows(withNames('SELECT entity, year, life FROM {life}'))).toEqual([
      { entity: 'France', life: 79, year: 2000 },
      { entity: 'France', life: 80, year: 2001 },
      { entity: 'Kenya', life: 52, year: 2000 },
    ]);
  });

  it.each([
    ['The SQL holds 2 statements', 'SELECT 1; SELECT 2'],
    ['The SQL holds no statement', '-- nothing'],
    ['This is not a SELECT', 'DROP TABLE {life}'],
    ['PIVOT needs its values listed', 'PIVOT {life} ON year USING max(life) GROUP BY entity'],
    ['such as SELECT * FROM (PIVOT', 'SELECT * FROM (PIVOT {life} ON kind USING count(*))'],
    ['/etc/hosts is not a staged table', "SELECT * FROM '/etc/hosts'"],
    ['other.main.x is not a staged table', 'SELECT * FROM other.main.x'],
    ['globalstats_dataframe_describe lists', 'DESCRIBE {life}'],
    ['information_schema.tables belongs to', 'SELECT * FROM information_schema.tables'],
    ['duckdb_tables belongs to', 'SELECT life AS duckdb_tables FROM {life}'],
    ['The function read_csv is not available', "SELECT * FROM read_csv('x')"],
    ['The function current_setting is not available', "SELECT current_setting('threads')"],
    ['The function sleep_ms is not available', 'SELECT sleep_ms(1)'],
    ['such as range() over a column', 'SELECT * FROM {life} t, range(t.year)'],
  ])('says why: %s', async (words, sql) => {
    expect((await failureOf(caller.query(withNames(sql)))).message).toContain(words);
  });

  it('is not one that only mentions what is refused', async () => {
    const sql = `SELECT 'DROP TABLE x; SHOW TABLES' a, 'read_csv(''/etc/hosts'')' b, "life" c
      FROM {life} /* information_schema.tables; DELETE */ WHERE life = 52 -- ATTACH 'x.db'`;
    expect(await caller.rows(withNames(sql))).toEqual([
      { a: 'DROP TABLE x; SHOW TABLES', b: "read_csv('/etc/hosts')", c: 52 },
    ]);
  });

  it('is not one that names a column after a refused function', async () => {
    const sql = `SELECT version, sleep_ms AS stats, 'version()' AS "user"
      FROM (SELECT 1 AS version, life AS sleep_ms FROM {life} WHERE life = 52)`;
    expect(await caller.rows(withNames(sql))).toEqual([
      { stats: 52, user: 'version()', version: 1 },
    ]);
  });

  it('is not one that works on values, whatever the engine calls the function', async () => {
    const sql = `SELECT pg_typeof(1) a, typeof(1) b, now() IS NOT NULL c, today() IS NOT NULL d,
      json_valid('{}') e, json_extract_string('{"k": "v"}', 'k') f, json_object('k', 1)::VARCHAR g,
      random() < 1 h, uuid() IS NOT NULL i, log(10) j`;
    expect(await caller.rows(sql)).toEqual([
      {
        a: 'integer',
        b: 'INTEGER',
        c: true,
        d: true,
        e: true,
        f: 'v',
        g: '{"k":1}',
        h: true,
        i: true,
        j: 1,
      },
    ]);
  });
});
