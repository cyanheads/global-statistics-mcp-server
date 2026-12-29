# global-statistics-mcp-server - Directory Structure

Generated on: 2026-12-28 23:25:24

```text
global-statistics-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build-regions.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   ├── review-group-names.ts
│   └── tree.ts
├── skills/
│   └── global-statistics-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── dataframe-describe.tool.ts
│   │   │   │   ├── dataframe-drop.tool.ts
│   │   │   │   ├── dataframe-query.tool.ts
│   │   │   │   ├── describe-dataset.tool.ts
│   │   │   │   ├── get-data.tool.ts
│   │   │   │   ├── rank-entities.tool.ts
│   │   │   │   ├── search-charts.tool.ts
│   │   │   │   └── search-indicators.tool.ts
│   │   │   ├── blank-as-unset.ts
│   │   │   ├── change-fields.ts
│   │   │   ├── count-input.ts
│   │   │   ├── data-notices.ts
│   │   │   ├── dataset-fields.ts
│   │   │   ├── documentation-fields.ts
│   │   │   ├── get-data-output.ts
│   │   │   ├── markdown-fields.ts
│   │   │   ├── notice.ts
│   │   │   ├── rank-entities-output.ts
│   │   │   ├── ranking-notices.ts
│   │   │   ├── text-input.ts
│   │   │   └── time-input.ts
│   │   └── instructions.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   ├── canvas-bridge.ts
│   │   │   ├── canvas-errors.ts
│   │   │   ├── column-names.ts
│   │   │   ├── result-size.ts
│   │   │   ├── row-budget.ts
│   │   │   ├── sql-failure.ts
│   │   │   ├── sql-problems.ts
│   │   │   ├── sql-statement.ts
│   │   │   ├── staged-rows.ts
│   │   │   └── table-records.ts
│   │   └── owid/
│   │       ├── data/
│   │       │   ├── country-groups.json
│   │       │   └── regions.json
│   │       ├── annotations.ts
│   │       ├── byte-lru-cache.ts
│   │       ├── change.ts
│   │       ├── chart-columns.ts
│   │       ├── chart-service.ts
│   │       ├── credit.ts
│   │       ├── csv-table.ts
│   │       ├── data-table.ts
│   │       ├── dataset-description.ts
│   │       ├── dataset-errors.ts
│   │       ├── dataset-ref.ts
│   │       ├── dataset-service.ts
│   │       ├── entity-resolver.ts
│   │       ├── indicator-service.ts
│   │       ├── owid-client.ts
│   │       ├── periods.ts
│   │       ├── ranking-errors.ts
│   │       ├── ranking.ts
│   │       ├── regions.ts
│   │       ├── request-group.ts
│   │       ├── row-selection.ts
│   │       ├── search-service.ts
│   │       ├── shared-loads.ts
│   │       └── upstream-schema.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   └── owid/
│   │       ├── daily-covid-cases-deaths-7-day-ra.csv
│   │       ├── daily-covid-cases-deaths-7-day-ra.metadata.json
│   │       ├── electricity-mix.dimensions.json
│   │       ├── electricity-mix.metadata.json
│   │       ├── electricity-mix.solar.csv
│   │       ├── electricity-mix.solar.metadata.json
│   │       ├── forbidden.json
│   │       ├── homicide-rate.metadata.json
│   │       ├── indicator-1118466.data.json
│   │       ├── indicator-1118466.metadata.json
│   │       ├── indicator-1325528.metadata.json
│   │       ├── indicator-search-gdp-ppp.json
│   │       ├── indicator-search-glossary.json
│   │       ├── indicator-search-poverty-215.json
│   │       ├── indicator-search-unrelated.json
│   │       ├── indicator-search.json
│   │       ├── life-expectancy-vs-gdp-per-capita.csv
│   │       ├── life-expectancy-vs-gdp-per-capita.metadata.json
│   │       ├── life-expectancy.csv
│   │       ├── life-expectancy.metadata.json
│   │       ├── maternal-mortality.config.json
│   │       ├── maternal-mortality.csv
│   │       ├── maternal-mortality.metadata.json
│   │       ├── not-found.html
│   │       ├── not-found.json
│   │       ├── population-and-demography.births.csv
│   │       ├── population-and-demography.births.metadata.json
│   │       ├── population-and-demography.dimensions.json
│   │       ├── population-with-un-projections.csv
│   │       ├── population-with-un-projections.metadata.json
│   │       ├── poverty-comparable-surveys.csv
│   │       ├── poverty-comparable-surveys.metadata.json
│   │       ├── poverty.csv
│   │       ├── poverty.dimensions.json
│   │       ├── poverty.metadata.json
│   │       ├── q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people.csv
│   │       ├── q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people.metadata.json
│   │       ├── search-browse.json
│   │       ├── search-energy-covering.json
│   │       ├── search-last-page.json
│   │       ├── search-measles.json
│   │       ├── search-none.json
│   │       ├── search-past-the-end.json
│   │       ├── search-unknown-parameter.json
│   │       ├── unknown-topic.json
│   │       ├── women-political-leaders.dimensions.json
│   │       └── women-political-leaders.metadata.json
│   ├── helpers/
│   │   ├── build-table.ts
│   │   ├── dataset-tool.ts
│   │   ├── error-result.ts
│   │   ├── expected-data.ts
│   │   ├── expected-documentation.ts
│   │   ├── expected-parts.ts
│   │   ├── expected-ranking.ts
│   │   ├── fake-upstream.ts
│   │   ├── markdown-reader.ts
│   │   ├── owid-fixtures.ts
│   │   ├── owid-site.ts
│   │   ├── own-words.ts
│   │   ├── render-notice.ts
│   │   ├── small-chart.ts
│   │   ├── sql-canvas.ts
│   │   ├── table-rows.ts
│   │   └── virtual-time.ts
│   ├── integration/
│   │   ├── canvas-bridge.int.test.ts
│   │   ├── column-names.int.test.ts
│   │   ├── dataframe-describe.int.test.ts
│   │   ├── dataframe-drop.int.test.ts
│   │   ├── dataframe-query.int.test.ts
│   │   ├── get-data-stage.int.test.ts
│   │   ├── instructions.int.test.ts
│   │   ├── owid-client.int.test.ts
│   │   ├── row-budget.int.test.ts
│   │   ├── server-config.int.test.ts
│   │   ├── sql-problems.int.test.ts
│   │   ├── sql-statement.int.test.ts
│   │   └── staged-rows.int.test.ts
│   ├── mcp-server/
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── describe-dataset.tool.test.ts
│   │   │   │   ├── get-data-changes.tool.test.ts
│   │   │   │   ├── get-data-errors.tool.test.ts
│   │   │   │   ├── get-data.tool.test.ts
│   │   │   │   ├── rank-entities-coverage.tool.test.ts
│   │   │   │   ├── rank-entities-errors.tool.test.ts
│   │   │   │   ├── rank-entities.tool.test.ts
│   │   │   │   ├── search-charts.tool.test.ts
│   │   │   │   └── search-indicators.tool.test.ts
│   │   │   ├── blank-as-unset.test.ts
│   │   │   ├── count-input.test.ts
│   │   │   ├── data-notices.test.ts
│   │   │   ├── documentation-fields.test.ts
│   │   │   ├── get-data-output.test.ts
│   │   │   ├── input-limits.test.ts
│   │   │   ├── markdown-fields.test.ts
│   │   │   ├── notice.test.ts
│   │   │   ├── rank-entities-output.test.ts
│   │   │   ├── ranking-notices.test.ts
│   │   │   ├── time-input.test.ts
│   │   │   └── tool-switches.test.ts
│   │   └── instructions.test.ts
│   ├── scripts/
│   │   ├── build-regions.test.ts
│   │   └── review-group-names.test.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   └── column-names.test.ts
│   │   └── owid/
│   │       ├── annotations.test.ts
│   │       ├── byte-lru-cache.test.ts
│   │       ├── change.test.ts
│   │       ├── chart-service-failures.test.ts
│   │       ├── chart-service.test.ts
│   │       ├── credit.test.ts
│   │       ├── csv-table.test.ts
│   │       ├── data-table.test.ts
│   │       ├── dataset-description.test.ts
│   │       ├── dataset-errors.test.ts
│   │       ├── dataset-ref.test.ts
│   │       ├── dataset-service.test.ts
│   │       ├── entity-resolver.test.ts
│   │       ├── indicator-service.test.ts
│   │       ├── owid-client.test.ts
│   │       ├── periods.test.ts
│   │       ├── ranking-errors.test.ts
│   │       ├── ranking.test.ts
│   │       ├── regions.test.ts
│   │       ├── request-group.test.ts
│   │       ├── row-selection.test.ts
│   │       ├── search-service.test.ts
│   │       ├── shared-loads.test.ts
│   │       └── upstream-schema.test.ts
│   └── index.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
