# Developer Protocol

**Server:** global-statistics-mcp-server
**Version:** 0.2.1
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.29`
**Engines:** Bun ≥1.5.0, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.6.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts** — scaffold new definitions using the `add-tool`, `add-app-tool`, `add-resource`, `add-prompt` skills
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Tool surface

| Tool | Does |
|:-----|:-----|
| `globalstats_search_charts` | Keyword search over charts and chart views, filtered by country and topic |
| `globalstats_search_indicators` | Search indicators by meaning, including series with no chart |
| `globalstats_describe_dataset` | Documentation without values: a chart's view choices, entities, producer records |
| `globalstats_get_data` | Observations by entity and time, change for named entities, optional staging |
| `globalstats_rank_entities` | Rank by value or change, place named entities, name the missing |
| `globalstats_dataframe_describe` | Columns, credit and expiry of staged tables |
| `globalstats_dataframe_query` | One read-only DuckDB `SELECT` over staged tables |
| `globalstats_dataframe_drop` | Drop a staged table. Off unless `GLOBALSTATS_DATAFRAME_DROP_ENABLED=true` |

No resources or prompts are defined. The one published skill, `skills/global-statistics-guide/`, is served as `skill://` through `createApp({ skills: 'skills' })`. `docs/design.md` holds the full contracts and the reasons for them. It quotes the tool descriptions, recovery texts, notices and server instructions word for word, so change it with them.

---

## Domain facts

**The `dataset` string** is the only identifier: a chart slug (`life-expectancy`), a slug with every dimension of its view (`electricity-mix?frequency=annual&metric=share_of_generation&source=solar`) or `indicator:<id>`. Chart URLs and bare indicator IDs are normalized (`services/owid/dataset-ref.ts`). A multi-view slug missing a dimension is refused in the data tools, because the upstream would fill in a default without saying so; `describe_dataset` returns the choices.

**Limits**

| What | Limit |
|:-----|:------|
| `limit`: search charts, search indicators | default 20 and 10, cap 100 |
| `limit`: get data, rank, query | default 100, 20 and 100, cap 5000 |
| Entity lists | `get_data` and `rank_entities` serve 100; chart search `countries` searches up to 50 translated names (up to 500 accepted and clamped when `GLOBALSTATS_CLAMP_LIMITS=true`; `require_all_countries: true` >50 throws `too_many_countries`) |
| Chart search paging | `page` 0–999, first 1,000 matches |
| One download | 64 MB decoded, then `dataset_too_large` |
| Tool call deadline | 45 s across all its requests; 20 s per attempt, two retries |
| Upstream requests and dataset loads at once | 6 and 4 |
| Staged rows per tenant | 2,500,000 |
| SQL | 10,000 characters; 30 s, its wait included; two queries at once, 20 waiting |
| SQL result | 32 MB as `services/canvas/result-size.ts` counts it, and 1,000 columns, then `result_too_large` |
| Text inputs | `dataset` 4,000 characters, `query` and column names 500, places and `topic` 200, times 50 (`mcp-server/tools/text-input.ts`); `columns` 100 items |

An over-cap `limit` or place list (`entities`, `countries`; up to 500) is served at its cap with a notice (`mcp-server/tools/count-input.ts`); blank items are dropped before counting and empty/all-blank arrays normalize to unset (`mcp-server/tools/blank-as-unset.ts`).

**Cache.** Datasets are held as columns in a 64 MB least-recently-used cache for one hour; metadata and indicator records have their own 16 MB. Calls for one dataset share a download. `retrievedAt` is when the cached copy was fetched; when it differs between two pages, the data was reloaded.

**Staged tables** (`services/canvas/`) are named `df_XXXXX_XXXXX`, with provenance in `ctx.state` so SQL results keep their credit. A table expires one hour after its last read; one unread for 10 minutes can be dropped to make room. Over HTTP with auth off, every caller shares one canvas, so `dataframe_describe` requires a table name. With `CANVAS_PROVIDER_TYPE=none` the dataframe tools are disabled, `stage` is absent from the schema, and no notice, recovery or instruction may mention them.

**Data rules.** A missing value is never 0 and a missing time is never replaced by a nearby one. `__projected` columns are projections, though not every projection is marked. A change in one can start in the observed column with the same title and unit. World, continents and income groups are entities too, told apart by `kind`. A group of countries the regions table lacks is `aggregate` only if `services/owid/data/country-groups.json` names it, and `other` if not. A former state is `country` with `isFormer` (`is_former` in staged tables, never `NULL`), often beside its successors. Producers can forbid redistribution (`not_redistributable`): describe and link, never return values. Upstream text is escaped in `content[]` and left raw in `structuredContent`.

---

## Config

| Env var | Default | Effect |
|:--------|:--------|:-------|
| `CANVAS_PROVIDER_TYPE` | `duckdb` (set in `src/index.ts`; the framework's own default is `none`) | `none` turns SQL off |
| `GLOBALSTATS_CLAMP_LIMITS` | `true` | `false` rejects an over-cap `limit` or place list (`entities`, `countries`) and post-translation overflow in `search_charts` |
| `GLOBALSTATS_DATAFRAME_DROP_ENABLED` | `false` | Registers `globalstats_dataframe_drop`. Needs SQL on |

All three shape the tool list, so definitions read them at import with `toolSwitches()` from `src/config/server-config.ts`, which never throws; `getServerConfig()` in `setup()` reports an invalid value. `manifest.json` fixes `CANVAS_PROVIDER_TYPE=none`.

---

## Patterns

### Tool

From `search-indicators.tool.ts`, shortened:

```ts
export const searchIndicatorsTool = tool('globalstats_search_indicators', {
  title: 'Search indicators',
  description: 'Search Our World in Data indicators by meaning, grouping releases that share a catalog path and title among the top 100 matches …',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    query: searchText.regex(/\S/, 'Expected some words to look for').describe('What the indicator measures.'),
    limit: limitInput.schema,
  }),
  output: z.object({
    indicators: z.array(z.object({ dataset: z.string().describe('Pass this to the other globalstats tools.') /* … */ })
      .describe('An indicator.')).describe('Matching indicator series, best match first. …'),
  }),
  enrichment: { notice: z.string().optional().describe('What to know about this result.') /* … */ },
  errors: [
    { reason: 'rate_limited', code: JsonRpcErrorCode.RateLimited, when: 'Our World in Data is limiting requests.',
      recovery: DATASET_RECOVERY.rate_limited, retryable: true, thrownBy: 'service' },
  ],

  async handler(input, ctx) {
    const { count: cap, notice } = limitInput.clamp(input.limit, ctx);
    const result = await getSearchService().searchIndicators(input.query, cap, openCall(ctx));
    setNotice(ctx, [notice, describeMatches(result.hits), describeTruncation(result, cap)]);
    return { indicators: result.hits };
  },

  // content[] carries the same data as structuredContent.
  format: ({ indicators }) => {
    const text = markdown();
    for (const indicator of indicators) text.h3(`Dataset ${code(indicator.dataset)}`) /* … */;
    return [{ type: 'text', text: text.build() }];
  },
});
```

`openCall(ctx)` starts the call's deadline and carries its signal to every request.

### Server identity

```ts
await createApp({
  name: 'global-statistics-mcp-server',
  title: 'global-statistics-mcp-server',
  // Sends nothing unless the user sets MCP_USAGE_REPORTING=true.
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  sessionMode: 'stateless',
  instructions: buildInstructions(toolSwitches()),
  skills: 'skills',
  tools: [/* the eight definitions */],
  setup(core) { /* config parse, services, canvas bridge */ },
});
```

The description comes from `package.json`; never pass `description` or `websiteUrl`.

---

## Context

What this server uses from `ctx`:

| Property | Use |
|:---------|:----|
| `ctx.log` | Request-scoped logger. It also reaches the client, so treat it as client-visible |
| `ctx.state` | Tenant-scoped storage for staged tables' provenance |
| `ctx.enrich` | Totals, next offset or page, and `notice` (through `setNotice`) on both surfaces. Lands only with a declared `enrichment` block |
| `ctx.signal` | Cancellation, passed to every request and query |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

Each tool declares its `errors: [{ reason, code, when, recovery, retryable?, thrownBy? }]` inline. Most are thrown by services, through one factory per reason in `services/owid/dataset-errors.ts`, `ranking-errors.ts` and `services/canvas/canvas-errors.ts`, which also hold the recovery texts shared between tools. Put what the recovery refers to (column names, suggestions, choices) in the message as well as in `data`, because some clients show only text.

```ts
errors: [
  { reason: 'column_required', code: JsonRpcErrorCode.ValidationError,
    when: 'The dataset has several numeric columns and none was chosen.',
    recovery: RANKING_RECOVERY.column_required, thrownBy: 'service' },
],
// in the handler
if (others.length > 0) throw columnRequired(dataset, numeric);
```

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                  # createApp() entry point
  config/server-config.ts   # Env vars and the tool switches
  mcp-server/
    instructions.ts         # Server instructions, with and without SQL
    tools/
      definitions/          # One *.tool.ts per tool
      *.ts                  # Shared inputs, output shapes, rendering and notices
  services/
    owid/                   # HTTP client, search, loading, entities, ranking, change, credit
      data/regions.json     # Generated by scripts/build-regions.ts
      data/country-groups.json  # Groups the regions table lacks, kept by hand
    canvas/                 # Staging, the SQL guard, row budget, table records
scripts/
  build-regions.ts          # Regenerates regions.json
  review-group-names.ts     # Prints names to sort for country-groups.json
skills/global-statistics-guide/   # Published skill
tests/                      # config/, mcp-server/, services/, scripts/, integration/, fixtures/, helpers/
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `search-charts.tool.ts` |
| Tool names | snake_case with the `globalstats_` prefix | `globalstats_search_charts` |
| Directories | kebab-case | `src/mcp-server/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Drop one staged table and free its space before it expires.'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. Absent by default; usually none is needed |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree. This server publishes one, `global-statistics-guide`: when a tool change alters behavior the skill describes, update the skill in the same change.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree, one `@opentelemetry/api` version for the framework and the OTel SDK (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run test:coverage` | Tests with coverage |
| `bun run scripts/build-regions.ts` | Regenerate the bundled regions table from the upstream; review the diff. Stops when the new table has a name in `country-groups.json`: take it out of the list |
| `bun run scripts/review-group-names.ts` | Print the unlisted names on charts about countries, for a person to sort into `country-groups.json` by the rules in its header. Run after `build-regions.ts`; some 300 upstream requests |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |
| `bun run release:github` | Create the GitHub Release from the current version's annotated tag, with the `.mcpb` bundle attached |
| `bun run publish-mcp` | Publish `server.json` to the MCP Registry |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`bun run bundle` produces `dist/global-statistics-mcp-server.mcpb` for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose.

`scripts/clean-mcpb.ts` then prunes dev dependencies and strips what root-anchored patterns can't reach inside `node_modules/`: dependency-shipped agent docs, platform-specific native bindings, node-gyp build output, build-only package files and dependency test suites. DuckDB's native binding goes with them, so `manifest.json` fixes `CANVAS_PROVIDER_TYPE=none` and the bundle has no dataframe tools and no `stage` input; paging with `offset` still reaches every row. A bundle built before `.mcpbignore` or `clean-mcpb.ts` changed fails `lint:packaging` until `bun run bundle` rebuilds it. The `release-and-publish` skill attaches the bundle to the GitHub Release at the stable `releases/latest/download/global-statistics-mcp-server.mcpb` URL behind the README install badge.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`. A new variable also goes in `.env.example`, the README's Configuration table and `.codex-plugin/mcp.json` `env_vars`, and in `.claude-plugin/plugin.json` `userConfig` and `env`: both plugins deliver the same variables (see Checklist).

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `bun run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `bun run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

Use `git-wrapup`'s "Release PR mode", mode `straight-through`.

Run `git-wrapup` to verify the release, land the commit stack on `release/<version>`, and open a release PR. In the same run, continue into `release-and-publish` to fast-forward `main` locally, tag it, and publish to npm, the MCP Registry, GitHub Releases (including the MCPB bundle), and GHCR.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getDatasetService } from '@/services/owid/dataset-service.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). Regex/length constraints: declare them plainly on a `readOnlyHint: true` tool, where the framework reads a refused `''` as unset; on a tool that writes, wrap the field in the `blankAsUnset` helper from `add-tool`.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] Upstream wrapping: raw/domain/output schemas reviewed against real upstream sparsity/nullability before finalizing required vs optional fields
- [ ] Upstream wrapping: normalization and `format()` preserve uncertainty; do not fabricate facts from missing upstream data
- [ ] Upstream wrapping: tests include at least one sparse payload case with omitted upstream fields
- [ ] Registered in the `createApp()` `tools` array
- [ ] Canvas off: no output, error or instruction mentions a dataframe tool or `stage`
- [ ] Every data result carries `credit`; values a producer forbids redistributing are never returned
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] A change to `skills/global-statistics-guide/`: `lint:packaging` passes, and `field-test` verified every gate and identifier claim against live tool behavior
- [ ] `bun run devcheck` passes
