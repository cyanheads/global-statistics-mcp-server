/**
 * @fileoverview Our World in Data as the captured responses show it, traps included: a view it can't
 * read is answered with another dataset and a 200, and a missing indicator with a page of HTML. A
 * test replaces single answers with {@link FakeUpstream.on}.
 * @module tests/helpers/owid-site
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { type OwidCall, openCall } from '@/services/owid/owid-client.js';
import { csv, type FakeUpstream, json, type Reply, redirect, status } from './fake-upstream.js';
import { readFixture } from './owid-fixtures.js';

/** The one complete view of `electricity-mix` there are fixtures for. */
export const SOLAR = 'electricity-mix?frequency=annual&metric=share_of_generation&source=solar';

/** The one complete view of `population-and-demography` there are fixtures for. */
export const BIRTHS =
  'population-and-demography?age=all&indicator=births&sex=all&variant=estimates';

export const metadataPath = (slug: string) => `/grapher/${slug}.metadata.json`;
export const csvPath = (slug: string) => `/grapher/${slug}.csv`;
export const configPath = (slug: string) => `/grapher/${slug}.config.json`;
export const lookupPath = (slug: string) => `/multi-dim/${slug}.json`;
export const recordPath = (id: number) => `/v1/indicators/${id}.metadata.json`;
export const valuesPath = (id: number) => `/v1/indicators/${id}.data.json`;

/** A fixture as text. */
export const fixtureText = (file: string) => new TextDecoder().decode(readFixture(file));

/** A JSON fixture, for a test that changes it before serving it. Its type is as loose as the file. */
export const fixtureJson = (file: string): any => JSON.parse(fixtureText(file));

export const jsonFixture = (file: string): Reply => json(fixtureText(file));
export const csvFixture = (file: string): Reply => csv([readFixture(file)]);

/** The site's 404 for a chart or view it doesn't publish. */
export const notPublished: Reply = json(fixtureText('not-found.json'), { status: 404 });

/** The site's 404 for the dimensions of a chart that has one view, or doesn't exist. */
export const noDimensions: Reply = status(
  404,
  { 'content-type': 'text/plain;charset=UTF-8' },
  'Not found',
);

/** The page the API host answers a path with when it has nothing there. */
export const notFoundPage: Reply = status(
  404,
  { 'content-type': 'text/html; charset=utf-8' },
  fixtureText('not-found.html'),
);

/** The edge refusing a request, whatever it was for. */
export const blockedByEdge: Reply = status(
  403,
  { 'content-type': 'text/html; charset=UTF-8' },
  '<!DOCTYPE html><title>Attention Required!</title>',
);

/** What the site answers when a chart's producer doesn't let it share the values. */
export const restrictedCsv: Reply = json(fixtureText('forbidden.json'), { status: 403 });

/** The same answer, after a while on the fake clock. */
export const delayed =
  (milliseconds: number, reply: Reply): Reply =>
  async (request) => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
    return reply(request);
  };

/** Answers by the view in the query, and with `otherwise` for any other. */
export function byView(replies: Readonly<Record<string, Reply>>, otherwise: Reply): Reply {
  return (request) => {
    const view = new URLSearchParams(request.url.search);
    view.delete('useColumnShortNames');
    view.sort();
    return (replies[view.toString()] ?? otherwise)(request);
  };
}

/** A renamed chart. A parameter of the request replaces the target's own, as on the real site. */
export function movedTo(path: string, view: string): Reply {
  return (request) => {
    const query = new URLSearchParams(view);
    for (const [name, value] of request.url.searchParams) query.set(name, value);
    return redirect(`${path}?${query}`)(request);
  };
}

/** The default view of `electricity-mix`, sent when no dimension is given. */
const DEFAULT_VIEW_CSV = 'entity,code,year,total_generation__twh\nFrance,FRA,2000,532.56\n';

/**
 * What {@link BIRTHS} is answered with when some of its dimensions are left out: the same dataset,
 * with only the ones given repeated. Any other choice isn't published.
 */
const birthsMetadata: Reply = (request) => {
  const metadata = fixtureJson('population-and-demography.births.metadata.json');
  const given = Object.keys(metadata.activeFilters).filter((name) =>
    request.url.searchParams.has(name),
  );
  if (given.some((name) => request.url.searchParams.get(name) !== metadata.activeFilters[name])) {
    return notPublished(request);
  }
  const activeFilters = Object.fromEntries(
    given.map((name) => [name, metadata.activeFilters[name]]),
  );
  return json({ ...metadata, activeFilters })(request);
};
const birthsCsv = csvFixture('population-and-demography.births.csv');

/** Puts every chart and indicator there are fixtures for in place. */
export function serveOwid(upstream: FakeUpstream): FakeUpstream {
  const solarView = 'frequency=annual&metric=share_of_generation&source=solar';
  for (const slug of ['life-expectancy', 'maternal-mortality', 'homicide-rate']) {
    upstream
      .on(metadataPath(slug), jsonFixture(`${slug}.metadata.json`))
      .on(configPath(slug), jsonFixture('maternal-mortality.config.json'))
      .on(lookupPath(slug), noDimensions);
  }
  return upstream
    .on(csvPath('life-expectancy'), csvFixture('life-expectancy.csv'))
    .on(csvPath('maternal-mortality'), csvFixture('maternal-mortality.csv'))
    .on(csvPath('homicide-rate'), restrictedCsv)
    .on(
      metadataPath('electricity-mix'),
      byView(
        {
          '': jsonFixture('electricity-mix.metadata.json'),
          [solarView]: jsonFixture('electricity-mix.solar.metadata.json'),
        },
        notPublished,
      ),
    )
    .on(
      csvPath('electricity-mix'),
      byView(
        { '': csv([DEFAULT_VIEW_CSV]), [solarView]: csvFixture('electricity-mix.solar.csv') },
        notPublished,
      ),
    )
    .on(configPath('electricity-mix'), notPublished)
    .on(lookupPath('electricity-mix'), jsonFixture('electricity-mix.dimensions.json'))
    .on(metadataPath('population-and-demography'), birthsMetadata)
    .on(csvPath('population-and-demography'), birthsCsv)
    .on(configPath('population-and-demography'), notPublished)
    .on(
      lookupPath('population-and-demography'),
      jsonFixture('population-and-demography.dimensions.json'),
    )
    .on(
      metadataPath('women-political-leaders'),
      jsonFixture('women-political-leaders.metadata.json'),
    )
    .on(csvPath('women-political-leaders'), notPublished)
    .on(configPath('women-political-leaders'), notPublished)
    .on(
      lookupPath('women-political-leaders'),
      jsonFixture('women-political-leaders.dimensions.json'),
    )
    .on(
      metadataPath('share-electricity-solar'),
      movedTo(metadataPath('electricity-mix'), solarView),
    )
    .on(csvPath('share-electricity-solar'), movedTo(csvPath('electricity-mix'), solarView))
    .on(lookupPath('share-electricity-solar'), noDimensions)
    .on(metadataPath('no-such-chart'), notPublished)
    .on(csvPath('no-such-chart'), notPublished)
    .on(lookupPath('no-such-chart'), noDimensions)
    .on(recordPath(1118466), jsonFixture('indicator-1118466.metadata.json'))
    .on(valuesPath(1118466), jsonFixture('indicator-1118466.data.json'))
    .on(recordPath(1325528), jsonFixture('indicator-1325528.metadata.json'))
    .on(recordPath(99999999), notFoundPage)
    .on(valuesPath(99999999), notFoundPage);
}

/** A tool call that starts now. */
export const newCall = (signal?: AbortSignal): OwidCall =>
  openCall(createMockContext(signal ? { signal } : {}));
