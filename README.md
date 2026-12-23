<div align="center">
  <h1>@cyanheads/global-statistics-mcp-server</h1>
  <p><b>Search Our World in Data charts and indicators, compare countries over time, and rank them via MCP. STDIO or Streamable HTTP.</b>
  <div>8 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/global-statistics-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/global-statistics-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/global-statistics-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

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

Cross-country, long-run statistics from [Our World in Data](https://ourworldindata.org): health, energy, population, poverty, education, climate, and more. Find a chart or an indicator, read observations for named countries or regions with each one's change over the period, rank countries, and stage a dataset as a table for SQL. Every read and ranking carries the definitions, units, and sources Our World in Data publishes for its columns. No API key is needed. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above. Ships the `global-statistics-guide` agent skill (`skill://global-statistics-guide/SKILL.md`), which MCP clients read for the checks to make before stating, comparing, or ranking a value: breaks in method, shared periods, missing countries, and producers' licenses.

Our World in Data's own work is [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The original producers keep their own terms, which can be stricter, and each result names them, so credit both. When a producer doesn't let Our World in Data re-share its values, the server describes the chart without them. This project is not affiliated with Our World in Data.

The Claude Desktop bundle (`.mcpb`) ships with `CANVAS_PROVIDER_TYPE=none`, so it has no SQL tools.

### Tools

| Tool | Description |
|:---|:---|
| `globalstats_search_charts` | Search charts and chart views by keyword, country, and topic |
| `globalstats_search_indicators` | Search indicators by meaning, including series no chart shows |
| `globalstats_describe_dataset` | Read a dataset's documentation and a multi-view chart's choices, without values |
| `globalstats_get_data` | Read observations by entity and time, with the change for named entities |
| `globalstats_rank_entities` | Rank countries or aggregates by value or by change, and place named ones |
| `globalstats_dataframe_describe` | List the columns, source, credit, and expiry of staged tables |
| `globalstats_dataframe_query` | Run one read-only SQL `SELECT` over staged tables |
| `globalstats_dataframe_drop` | Drop a staged table. Off unless `GLOBALSTATS_DATAFRAME_DROP_ENABLED=true` |

## Capability reference

`globalstats_describe_dataset`, `globalstats_get_data`, and `globalstats_rank_entities` take a `dataset` string from a search hit: a chart slug (`life-expectancy`), a slug with its view (`electricity-mix?frequency=annual&metric=share_of_generation&source=solar`), or `indicator:<id>`. A chart URL works too. A `limit` above a tool's maximum returns the maximum with a notice.

### `globalstats_search_charts` <sub>tool</sub>

- `query` (omit to browse), up to 50 `countries` with `require_all_countries`, and `topic`; `limit` defaults to 20, at most 100, paged by `page` from 0 through the first 1,000 matches
- Each hit has its `dataset`, title, sources, URL, and `matchedCountries`; `totalCount` is a lower bound when `totalIsEstimate` is true
- The `countries` filter uses Our World in Data's search index, which misses some coverage

---

### `globalstats_search_indicators` <sub>tool</sub>

- `query` is required; `limit` defaults to 10, at most 100, with no paging
- Hits carry `dataset`, `score`, `chartCount`, and `catalogPath`, whose date tells releases of one title apart; a notice flags weak matches

---

### `globalstats_describe_dataset` <sub>tool</sub>

- For a chart with several views, the slug alone or with only some dimensions returns the choices; the read and ranking tools refuse it as `view_required`. `include_entities` lists every entity
- `detail: "full"` adds key points, processing notes, breaks in method, the producer's own description, and complete citations
- Returns coverage, producer records with their licenses, and `redistributable` when known; it reads no values, so it also works for data that can't be redistributed

---

### `globalstats_get_data` <sub>tool</sub>

- Up to 100 `entities` (English names, ISO codes, or `OWID_` codes), a `from` / `to` period, up to 100 `columns`, and `latest_only`; `limit` defaults to 100, at most 5,000 rows, with `offset`
- Naming entities adds `changes` on the first page (not with `latest_only`): each one's first and last value and the difference, in percentage points for percentages. When those times differ, `sharedPeriod` gives the period every change can be measured over, if there is one
- With `from` set, a projection named in `columns` is measured from the first value in the period, which can be an observed one
- Missing data is reported in `unmatched` (with suggested names) and `withoutRows` (with the nearest times that have a value); no other year is substituted. A `latest_only` row is blank in a column that ends sooner, and a notice names it
- `stage: true` also loads every matching row into a table for SQL

---

### `globalstats_rank_entities` <sub>tool</sub>

- Ranks one `column` (required when the dataset has several numeric ones) at `time`, or by `change` or `percent_change` since `change_from`; `order` is `highest` or `lowest`; `limit` defaults to 20, at most 5,000, with `offset`
- Ranks countries unless `group` is `aggregates` or `all`; `within` limits to a region's countries, and up to 50 `entities` get their positions, which also covers groups such as the G7 that `within` lacks
- The default `time` is the latest at which at least half of the ranked entities have a value; `max_age_years` admits older values, and `include_missing` names the countries left out
- A named projection can be ranked by its change since an observed year, such as population from 2000 to 2050
- `percent_change` leaves out percentages, temperatures in °C or °F, scores that go below 0, and starts that are zero, negative or close to zero in a series that also goes below it; rank those by `change`
- Former states such as the USSR are ranked with countries and marked `isFormer`; a notice names them when countries of today are ranked too

---

### `globalstats_dataframe_describe` <sub>tool</sub>

- Takes a `table` name, or lists all of your tables. Over HTTP with auth off, callers share one space and `table` is required
- Returns SQL column names and types, row count, `expiresAt`, annotations, and credit
- A table expires an hour after its last read. Staged tables share a budget of 2,500,000 rows per tenant, and one unread for 10 minutes can be dropped to make room

---

### `globalstats_dataframe_query` <sub>tool</sub>

- One DuckDB `SELECT` of up to 10,000 characters; `limit` defaults to 100, at most 5,000 rows; `sources` credits each table the query reads
- Every table has `entity`, `code`, `kind`, `is_former`, `time`, and `year`. World, continents, other groups, and former states are rows too, so keep only `kind = 'country' AND NOT is_former` before aggregating countries
- Rows are never cut to fit: a result over 32 MB or 1,000 columns fails as `result_too_large`. A query over 30 seconds fails as `query_timeout`, and one that waits too long behind others as `sql_busy`

---

### `globalstats_dataframe_drop` <sub>tool</sub>

- Takes a `table` name; `dropped` is false when there was no such table
- Registered only when `GLOBALSTATS_DATAFRAME_DROP_ENABLED=true` and SQL is on

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Our World in Data-specific:

- One `dataset` string covers charts, views of multi-view charts, and single indicators
- A bundled copy of Our World in Data's regions table, with a reviewed list of other country groups, resolves country names and codes and keeps aggregates out of country rankings. Names match with any dash or apostrophe, as pasted text has them
- Datasets are fetched whole, filtered locally, and cached in memory for up to an hour
- At most six upstream requests at once, retried on transient failures, under one 45-second deadline per tool call; a download over 64 MB fails as `dataset_too_large`

Agent-friendly output:

- Provenance: `credit` on every data result and SQL source, with `retrievedAt` on reads and rankings
- Breaks in method: `note` and `annotations` travel with the numbers they affect, and a notice names the changes that cross a break
- Gaps stay visible: missing values are never filled or taken from another time, and projection columns end in `__projected`
- Typed failures: reasons such as `view_required` and `not_redistributable` come with a recovery step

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

For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `CANVAS_PROVIDER_TYPE` | `duckdb` turns SQL on. `none` removes the dataframe tools and the `stage` input. | `duckdb` |
| `GLOBALSTATS_CLAMP_LIMITS` | Serve an over-cap `limit` at the cap with a notice. `false` rejects it. | `true` |
| `GLOBALSTATS_DATAFRAME_DROP_ENABLED` | Register `globalstats_dataframe_drop`. Needs SQL on. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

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
| `skills/` | The published `global-statistics-guide` agent skill, served over MCP and shipped in the package, the `.mcpb` bundle, and the Docker image. |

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

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details. The license covers the server's code, not the data it returns.
