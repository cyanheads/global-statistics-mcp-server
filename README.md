<div align="center">
  <h1>@cyanheads/global-statistics-mcp-server</h1>
  <p><b>Search Our World in Data charts and indicators, compare countries over time, and rank them via MCP. STDIO or Streamable HTTP.</b>
  <div>7 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/global-statistics-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/global-statistics-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/global-statistics-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/global-statistics-mcp-server/releases/latest/download/global-statistics-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22global-statistics-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fglobal-statistics-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://global-statistics.caseyjhand.com/mcp](https://global-statistics.caseyjhand.com/mcp)

</div>

---

## Overview

Cross-country data from [Our World in Data](https://ourworldindata.org): over 12,000 charts on health, energy, population, poverty, climate, and more. See how far child mortality has fallen in Nigeria since 1990, or rank EU countries by how much their solar share grew. No API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `globalstats_search_charts` | Find a chart by keyword, country, or topic |
| `globalstats_search_indicators` | Find a data series by meaning, including those no chart shows |
| `globalstats_describe_dataset` | Read what a dataset measures, how it was made, and who produced it, or list the views of a chart that has several |
| `globalstats_get_data` | Read values for countries and regions over a period, with each named one's change from start to end |
| `globalstats_rank_entities` | Rank countries by value or by change since an earlier time, and see where the ones you name stand |
| `globalstats_dataframe_describe` | List the columns, source, and expiry of a table staged for SQL |
| `globalstats_dataframe_query` | Run a read-only SQL `SELECT` over staged tables, to join datasets or add up countries |
| `globalstats_dataframe_drop` | Drop a staged table. Not listed unless `GLOBALSTATS_DATAFRAME_DROP_ENABLED=true` |

Ships the [`global-statistics-guide`](./skills/global-statistics-guide/SKILL.md) agent skill (`skill://global-statistics-guide/SKILL.md`): checks to make before stating, comparing, or ranking a number.

## Capability reference

The tools share these inputs:

- `dataset` is copied from a search hit: a chart (`life-expectancy`), one view of a chart that has several (`electricity-mix?frequency=annual&metric=share_of_generation&source=solar`), or a single data series (`indicator:<id>`)
- A chart link from ourworldindata.org also works as `dataset`. Links to explorer pages and articles don't
- Countries and regions take English names, ISO codes, common aliases such as `UK` or `DRC`, or Our World in Data's own codes, such as `OWID_WRL` for World
- Times are written the way the dataset writes them: `2023`, `2014-Q2`, `2019-01`, `2009-W40`, or `2020-01-09`. Years before 1 CE are negative

### `globalstats_search_charts` <sub>tool</sub>

- Search by `query`, up to 50 `countries` (by translated name; up to 500 accepted and clamped with a notice unless `require_all_countries` is true), and `topic`, all optional. An unknown topic fails with the full list
- Put places in `countries`: a place name in `query` hides charts that cover it without naming it
- `limit` goes up to 100 (default 20), and `page`, counting from 0, reaches the first 1,000 matches
- Each hit has its `dataset`, title, sources, and `matchedCountries`. Our World in Data's index misses some coverage, so drop `countries` if a chart you expect is absent
- Example: `{ "query": "child mortality", "countries": ["Nigeria", "India"] }`

---

### `globalstats_search_indicators` <sub>tool</sub>

- Matches `query` by meaning, such as "average years of schooling"; `limit` counts distinct series up to 100 (default 10), with no paging
- Groups releases that share a catalog path and title among the top 100 matches into one hit per series, leading with the newest release used by charts (or the newest release) and listing the rest in `otherReleases`
- Each hit has a `score`, a `chartCount` (0 when no chart shows it), and a `catalogPath` with its release date; when a search hits the 100-match ceiling, search by an indicator's exact title to check for newer or charted releases outside the top 100
- Unrelated words still get hits, so a notice says when even the best match is weak

---

### `globalstats_describe_dataset` <sub>tool</sub>

- Pass a multi-view chart's slug alone, such as `electricity-mix`, to list its choices. The read and ranking tools need one complete view and fail as `view_required` without it
- Returns coverage, columns with their units, and each producer's citation, link, and license where the source gives them
- `detail: "full"` adds processing notes and every noted break in method; `include_entities` lists every country and region
- Reads no values, so it also describes data whose producer doesn't allow re-sharing. The read and ranking tools refuse that data as `not_redistributable`

---

### `globalstats_get_data` <sub>tool</sub>

- Up to 100 `entities`, a period with `from` and `to`, and up to 100 `columns`, all optional. `limit` goes up to 5,000 rows (default 100), with `offset`
- `latest_only` returns one row per entity, its last observed one, and no `changes`
- Naming entities adds `changes`: the first and last value of each in the period and the difference, in percentage points for percentages. If they start or end at different times, `sharedPeriod` gives a period that fits them all, when there is one
- A missing year is never filled from another. `withoutRows` gives the nearest times that have a value, and `unmatched` suggests names for places it couldn't find
- `stage: true` also loads every matching row into a [SQL table](#features)
- Child mortality since 1990: `{ "dataset": "child-mortality", "entities": ["Nigeria", "India", "Brazil"], "from": "1990" }`

---

### `globalstats_rank_entities` <sub>tool</sub>

- `rank_by` is `value` (default), `change`, or `percent_change`; the last two need `change_from`. Name the `column` when the dataset has several numeric ones
- `order` is `highest` (default) or `lowest`, and `limit` goes up to 5,000 (default 20), with `offset`
- Ranks countries unless `group` is `aggregates` or `all`. `within` keeps to a region, such as Africa; for a group it doesn't know, such as the G7, name the members in `entities`
- Up to 100 `entities` get their rank whichever page they fall on, and `include_missing` names the countries with no value
- Without `time`, it takes the latest time at which at least half of the countries have a value. `max_age_years` lets in older values, for occasional surveys such as those on poverty
- Rank percentages, temperatures, and measures that can go below zero, such as net migration, by `change`. `percent_change` leaves out some or all of them
- Former states such as the USSR rank as countries, marked `isFormer`
- EU countries by growth in solar's share of electricity: `{ "dataset": "electricity-mix?frequency=annual&metric=share_of_generation&source=solar", "within": "European Union (27)", "rank_by": "change", "change_from": "2015" }`

---

### `globalstats_dataframe_describe` <sub>tool</sub>

- Takes a `table` name from `globalstats_get_data`, or lists all your tables without one. On an HTTP server without auth, all callers share one space, so the name is required
- Returns the SQL column names, types, and units, the row count, the credit, and `expiresAt`

---

### `globalstats_dataframe_query` <sub>tool</sub>

- One DuckDB `SELECT` of up to 10,000 characters, which can join tables; `limit` goes up to 5,000 rows (default 100)
- World, continents, and former states are rows too, so keep `kind = 'country' AND NOT is_former` before adding up countries
- `sources` credits every table the query reads. Counts and other 64-bit whole numbers come back as strings
- A query stops after 30 seconds, and a result over 32 MB or 1,000 columns fails as `result_too_large`

---

### `globalstats_dataframe_drop` <sub>tool</sub>

- Removes one `table` before it expires; `dropped` is false when there was no such table
- Needs `GLOBALSTATS_DATAFRAME_DROP_ENABLED=true` and SQL turned on

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Our World in Data-specific:

- Projections sit in their own columns, whose names end in `__projected`. Reads and rankings can measure change from an observed year to a projected one, such as population from 2000 to 2050
- SQL tables: a table expires an hour after its last query, or after 10 idle minutes when another needs the room. A caller's tables hold up to 2,500,000 rows together; callers who share a space share that limit
- A dataset stays in memory for up to an hour, so more questions about it don't download it again
- A call that reads Our World in Data stops after 45 seconds, and a dataset over 64 MB fails as `dataset_too_large`
- Our World in Data republishes other producers' figures, so the newest one can trail the producer's own release

Agent-friendly output:

- Definitions: each column in a read or ranking carries the definition and unit its source gives, so an ordinary question needs no second lookup
- Credit: every data result and SQL source names Our World in Data and the original producers in `credit`
- Breaks in method: `note` and `annotations` say where a series changed how it counts, and a notice names the countries whose change crosses such a break
- Typed failures: each `reason` comes with a recovery step, and `view_required` lists the choices still to make

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http global-statistics-mcp-server https://global-statistics.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add global-statistics-mcp-server -- npx -y @cyanheads/global-statistics-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "global-statistics-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/global-statistics-mcp-server"]
    }
  }
}
```

The `.mcpb` bundle for Claude Desktop runs without SQL, so it has no `globalstats_dataframe_*` tools and no `stage` input. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `CANVAS_PROVIDER_TYPE` | SQL tables. `none` removes the `globalstats_dataframe_*` tools and the `stage` input. | `duckdb` |
| `GLOBALSTATS_CLAMP_LIMITS` | Serve an over-cap `limit` or place list (`entities`, `countries`; up to 500) at its cap with a notice. `false` rejects the call. | `true` |
| `GLOBALSTATS_DATAFRAME_DROP_ENABLED` | Set to `true` to list `globalstats_dataframe_drop`. Needs SQL on. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/global-statistics-mcp-server.git
  cd global-statistics-mcp-server && bun install
  cp .env.example .env
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/global-statistics-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/global-statistics-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/global-statistics-mcp-server:latest"]`. To build locally, `docker build -t global-statistics-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point — registers the tools and starts the services. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`definitions/*.tool.ts`) and their shared input and output code. |
| `src/services/owid` | Our World in Data client, search, dataset loading, entity resolution, ranking, and credit. |
| `src/services/canvas` | Staged tables and the SQL guard over DuckDB. |
| `tests/` | Unit and integration tests. |
| `skills/` | The published `global-statistics-guide` agent skill. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in the `createApp()` array in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details. It covers the server's code, not the data it returns.

Our World in Data's own work is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The original producers keep their own terms, which can be stricter: credit both, and check a producer's license with `globalstats_describe_dataset` before you republish its data.

This project is not affiliated with Our World in Data.
