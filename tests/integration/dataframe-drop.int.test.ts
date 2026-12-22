/**
 * @fileoverview Tests for globalstats_dataframe_drop as a caller sees it.
 * @module tests/integration/dataframe-drop.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { expect, it } from 'vitest';
import { dataframeDropTool } from '@/mcp-server/tools/definitions/dataframe-drop.tool.js';
import { buildTable, numberColumn } from '../helpers/build-table.js';
import { type Caller, openCanvas } from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

failOnUnhandledRejections();

const table = () => buildTable([numberColumn('n')], [['France', '2000', 1]]);

/** Drops a table, and checks that both surfaces say what came of it. */
async function drop(caller: Caller, name: string): Promise<boolean> {
  const { result, text } = await caller.answer<{ dropped: boolean; table: string }>(
    dataframeDropTool,
    { table: name },
  );
  expect(result.table).toBe(name);
  expect(text).toContain(`**Table:** \`${name}\``);
  expect(text).toContain(`**Dropped:** ${result.dropped}`);
  return result.dropped;
}

it('drops the named table, once, and no other', async () => {
  const caller = openCanvas().caller();
  const [kept, dropped] = [await caller.stage(table()), await caller.stage(table())];
  expect(await drop(caller, dropped.name)).toBe(true);
  expect(await drop(caller, dropped.name)).toBe(false);
  expect(await caller.heldTables()).toEqual([kept.name]);
  expect(await caller.recordedTables()).toEqual([kept.name]);
});

it('drops nothing of another tenant’s, and doesn’t say there was something', async () => {
  const { caller } = openCanvas();
  const [owner, stranger] = [caller('owner'), caller('stranger')];
  const { name } = await owner.stage(table());
  expect(await drop(stranger, name)).toBe(false);
  expect(await owner.heldTables()).toEqual([name]);
});

it('makes room for another table', async () => {
  const caller = openCanvas({ limits: { rows: 1 } }).caller();
  const { name } = await caller.stage(table());
  await expect(caller.stage(table())).rejects.toMatchObject({
    data: { reason: 'stage_budget_exceeded' },
  });
  await drop(caller, name);
  await expect(caller.stage(table())).resolves.toMatchObject({ rowCount: 1 });
});

it('takes a name of up to 200 characters', async () => {
  const caller = openCanvas().caller();
  expect(await drop(caller, 'x'.repeat(200))).toBe(false);
  const { error } = await caller.refusal(dataframeDropTool, { table: 'x'.repeat(201) });
  expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
});

it.each([{}, { table: '' }])('needs a name: %j', async (input) => {
  const { error } = await openCanvas().caller().refusal(dataframeDropTool, input);
  expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
});
