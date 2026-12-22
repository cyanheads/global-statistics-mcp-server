/**
 * @fileoverview Holds each tenant to a number of staged rows, also while several calls stage at once.
 * @module services/canvas/row-budget
 */

import { stageBudgetExceeded } from './canvas-errors.js';

/** A table that is staged now. */
export interface StagedTableSize {
  /** When it is dropped unless it is read before then. */
  readonly expiresAtMs: number;
  readonly name: string;
  readonly rowCount: number;
}

/** How the budget sees and frees the tenant's tables. */
export interface StagedTables {
  /** Drops a table if it still expires when it did in `list()`, so one read since then is kept. */
  dropUnread(table: StagedTableSize): Promise<boolean>;
  list(): Promise<readonly StagedTableSize[]>;
}

/** Limits of {@link RowBudget}. */
export interface RowBudgetLimits {
  /** How long a table must go unread before it is dropped to make room. */
  readonly idleMs: number;
  /** Rows one tenant may have staged. */
  readonly rows: number;
  /** How long after its last read a table expires, from which that last read is worked out. */
  readonly tableTtlMs: number;
}

interface TenantBudget {
  /** Calls that hold a reservation or wait for one. The entry goes when the last leaves. */
  callers: number;
  /** Settles, and never rejects, when the last call in line has had its turn. */
  line: Promise<unknown>;
  /** Rows promised to tables that are loading, by table name. */
  readonly reserved: Map<string, number>;
}

/** The rows each tenant has staged or is loading. */
export class RowBudget {
  readonly #limits: RowBudgetLimits;
  readonly #tenants = new Map<string, TenantBudget>();

  constructor(limits: RowBudgetLimits) {
    this.#limits = limits;
  }

  /**
   * Reserves rows for a table about to load, dropping tables nobody has read for a while when that
   * makes enough room. Calls of one tenant take turns, and a turn ends once the rows are reserved,
   * so the loads themselves can overlap.
   *
   * @returns Ends the reservation. Call it when the load has finished or failed.
   * @throws {McpError} `stage_budget_exceeded`.
   */
  async reserve(
    tenantId: string,
    table: { readonly name: string; readonly rowCount: number },
    staged: StagedTables,
  ): Promise<() => void> {
    const tenant = this.#enter(tenantId);
    const leave = () => {
      tenant.reserved.delete(table.name);
      if (--tenant.callers === 0) this.#tenants.delete(tenantId);
    };
    const turn = tenant.line.then(async () => {
      await this.#makeRoom(tenant, table.rowCount, staged);
      tenant.reserved.set(table.name, table.rowCount);
    });
    tenant.line = turn.catch(() => undefined);
    try {
      await turn;
    } catch (error) {
      leave();
      throw error;
    }
    return leave;
  }

  #enter(tenantId: string): TenantBudget {
    let tenant = this.#tenants.get(tenantId);
    if (!tenant) {
      tenant = { callers: 0, line: Promise.resolve(), reserved: new Map() };
      this.#tenants.set(tenantId, tenant);
    }
    tenant.callers++;
    return tenant;
  }

  async #makeRoom(tenant: TenantBudget, needed: number, staged: StagedTables): Promise<void> {
    const tables = await listUnreserved(tenant, staged);
    const { idleMs, rows: limit, tableTtlMs } = this.#limits;
    const idleSince = Date.now() - idleMs;
    const idle = tables
      .filter(({ expiresAtMs }) => expiresAtMs - tableTtlMs <= idleSince)
      .sort((a, b) => a.expiresAtMs - b.expiresAtMs);
    const inUse = totalRows(tables) + [...tenant.reserved.values()].reduce((a, b) => a + b, 0);

    let excess = inUse + needed - limit;
    // Nothing is dropped for a call that would be refused all the same.
    if (excess <= totalRows(idle)) {
      for (const table of idle) {
        if (excess <= 0) break;
        if (await staged.dropUnread(table)) excess -= table.rowCount;
      }
    }
    if (excess > 0) throw stageBudgetExceeded({ inUse: limit + excess - needed, limit, needed });
  }
}

/**
 * The staged tables that hold no reservation, so that one still reserved just after it loaded counts
 * once. A load that ends during the listing can be missing from it and hold no reservation either,
 * so the tables are then listed again. No call adds a reservation during another's turn.
 */
async function listUnreserved(
  { reserved }: TenantBudget,
  staged: StagedTables,
): Promise<readonly StagedTableSize[]> {
  let before: number;
  let tables: readonly StagedTableSize[];
  do {
    before = reserved.size;
    tables = await staged.list();
  } while (reserved.size < before);
  return tables.filter(({ name }) => !reserved.has(name));
}

function totalRows(tables: readonly StagedTableSize[]): number {
  return tables.reduce((sum, { rowCount }) => sum + rowCount, 0);
}
