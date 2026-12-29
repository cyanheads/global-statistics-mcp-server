---
name: global-statistics-guide
description: Turn a question about countries over time into a sourced number with the globalstats_* tools (Our World in Data). Covers choosing between similar charts and indicators, picking a multi-view chart's view, telling a real change from a change of method, comparing places on one period, ranking countries and naming those with no figure, and SQL over staged tables. Use before stating, comparing or ranking a value from globalstats_* output.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.3"
---

## Scope

Our World in Data publishes cross-country, long-run statistics: health, energy, population, poverty, education, climate, technology and more. No key is needed. It republishes other producers' data, so the newest figure can trail the producer's own release. Explorer pages and articles are not covered.

## Identifiers

A `dataset` value is the only identifier. Take it from a hit of `globalstats_search_charts` or `globalstats_search_indicators`, or from a chart link the user gives, and pass it on unchanged.

- **A chart with one view** is its slug: `life-expectancy`.
- **A chart with several views** needs all its dimensions: `electricity-mix?frequency=annual&metric=share_of_generation&source=solar`. Each view is a different dataset. A search hit carries the full view. Starting from the slug alone, `globalstats_describe_dataset` lists every dimension and choice; starting from a partial or complete view narrows choices to those published with the other selected parts, and `notice` says when choices were left out and names the bare slug to list all of them. When a combination isn't published, `unknown_view` names close published views.
- **An indicator** is `indicator:<id>`: one data series, whether or not a chart shows it.

A renamed chart still answers under its old slug, and the new name can be one view of a larger chart. When a result has `redirectedFrom`, its `dataset` is the current name, so use that one from then on. Country and time selections in a pasted link are not applied.

## Gates

**Before choosing a dataset**

- Search charts first, with the subject in `query` and the places in `countries`. A place name in `query` hides the charts that cover it without naming it. Go to indicators when no chart fits, or when the question is about a series the charts leave out.
- Read the definition when titles are close. Emissions by production and by consumption, totals and per-person values, and different poverty lines are different datasets with similar names.
- `globalstats_search_indicators` groups releases that share a catalog path and title among the top 100 matches into one hit per series, leading with the newest release used by charts (or the newest release) and listing the remaining matched releases in `otherReleases`. Before using a hit whose `chartCount` is 0 or whose `catalogPath` date looks old, search again by its exact `title` to check for newer or charted releases outside the top 100 matches. When separate hits still share a title, prefer one with `chartCount` above 0, then the newest date in `catalogPath`.

**Before stating a number**

- Give the value's own time. It can be older than the time the user asked about.
- Say that a value is a projection when its column ends in `__projected` or has `isProjection` set. The `population_broad` views of `population-and-demography` mark past years (1950–2023) that way too.
- A value at a time still to come is a projection even in a column without the mark. `notice` says so for `latest_only` rows and rankings; in other reads, check the times yourself.
- A blank column in a `latest_only` row is not a missing series: it may end sooner than the others. `notice` names it; read that column alone for its own latest values.
- Check `unmatched` before saying a place has no data: the dataset may spell its name another way, and `suggestions` lists the nearest ones. Check `withoutRows` before saying it has none at all: it gives the first and last time that do have a value.
- Name the producers in `credit.citations` as well as Our World in Data.
- Before saying the data is free to reuse or republish, read each producer's `license` from `globalstats_describe_dataset`. `redistributable: true` only means Our World in Data may share the values, and CC BY 4.0 covers its own work: the child mortality chart is redistributable while one of its producers is listed as "Copyright © UNICEF".

**Before calling a change real**

- Read `note` and `annotations`. A break dated 2022 separates 2022 from the years before it. Compare values on one side of it, or say that the method changed in between. `notice` names the places whose change crosses one.
- No annotation doesn't mean no break. For a sudden jump, read the processing notes from `globalstats_describe_dataset` with full detail: for a dataset built from several sources they usually say which one covers which years. A jump where the source changes is a change of source.
- A change in a percentage is in percentage points. Don't restate it as a percent.
- When `percentChange` is absent, `percentChangeOmitted` says why. Don't work one out from the two values.
- A change whose start has a `column` runs from an observed value in that column to a projection. Say both. To get one from `globalstats_get_data`, name the projection in `columns` and set `from`; in `globalstats_rank_entities`, pass it as `column` with `change_from`.
- On weekly, monthly or quarterly data, compare the same point of each year. A January against a June measures the season too.

**Before comparing places**

- In `changes`, each entity has its own start and end. When the result has a `sharedPeriod` whose `from` and `to` differ, read the data again with them and compare those numbers. When they are equal, the places share only that one time: compare values, not changes. When starts or ends differ and there is no `sharedPeriod`, the changes can't be compared as they stand: `notice` says why and what to leave out or read alone. Do that, or say the periods differ. The one case with no `notice` is an observed column beside the projection whose change starts in it: those two always end apart.
- `Africa`, `Africa (WHO)` and `Africa (Ember)` have different members, because each producer defines its own regions. Compare regions from one definer only.

**Before reporting a ranking**

- Say how many countries were ranked and at what time. The default is the latest time with a value for at least half of them, so newer figures can exist for some.
- To answer which countries have no figure, set `include_missing`. Some never appear in the dataset at all, and only that list names them.
- With `max_age_years` above 0, the values come from different years. Say so.
- For a group that `within` doesn't have, such as the G7, name its members in `entities`. `positions` gives each one's value and its rank among all countries, not within the group.
- "Highest" and "largest increase" are different rankings. Rank by the one the user means.
- Rank scores and balances that can be negative, such as net migration, by `change`: `percent_change` leaves out some or all of them.
- Former states such as the USSR (`isFormer`) are ranked with countries. Where the countries that replaced one are ranked too, the same place counts twice, so say so or leave the former state out and renumber.

**When data can't be shared**

A `not_redistributable` error means the producer doesn't let Our World in Data pass its values on. No other tool here has them. `globalstats_describe_dataset` still gives the definition and the producer's link: hand those to the user, or search for another dataset on the subject.

## Workflows

**Two measures for the same countries.** Rank or read each dataset at the same time, then match rows on `code`. For more than a page, use SQL where the `globalstats_dataframe_*` tools are listed, or page with `offset`.

**SQL over staged tables,** when the `globalstats_dataframe_*` tools are listed. `globalstats_get_data` loads its whole selection into a table when asked to stage it, and returns the name in `table.name`. Keep every name: a shared server doesn't list them. A table expires an hour after its last use, and one left unused for 10 minutes can be dropped to make room. Then `globalstats_dataframe_describe` for the column names, and `globalstats_dataframe_query`.

- Keep only `kind = 'country'` before any sum, average or count of countries. World, continents and income groups are rows too, and excluding `aggregate` is not enough: a group the server doesn't know to be one has kind `other`.
- Former states (`is_former`) have kind `country` too, often for the same years as their successors. Add `AND NOT is_former` to a sum of countries and compare it with the `OWID_WRL` row. When it falls short, look for successors with no value: in `gdp-maddison-project-database` Russia is the only Soviet successor with one in 1950. For such years count the former state and leave out its successors.
- Join yearly tables on `code` and `year`. For monthly or daily data, join on `code` and `time`, or first reduce each table to one row per `code` and `year`. Names can differ between datasets. Some regions have no code, so join those on `entity`.
- Never add up percentages or per-person values. Weight them by population, or read the region's own row.
- A missing value is `NULL`, not 0.
- `sources` in a query result credits every table behind it. Cite those producers for a number you derived.
