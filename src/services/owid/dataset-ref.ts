/**
 * @fileoverview The `dataset` string: one value that names a chart, one view of a multi-view chart,
 * or an indicator.
 * @module services/owid/dataset-ref
 */

/** A chart, with the view parameters that select one of its datasets. Single-view charts have none. */
export interface ChartRef {
  readonly kind: 'chart';
  readonly slug: string;
  /** Dimension to choice, sorted by dimension. */
  readonly view: ReadonlyMap<string, string>;
}

/** One indicator, read on its own. */
export interface IndicatorRef {
  readonly id: number;
  readonly kind: 'indicator';
}

/** A parsed `dataset` value. */
export type DatasetRef = ChartRef | IndicatorRef;

/** Why a string isn't a dataset. */
export type DatasetRefProblem =
  | { readonly kind: 'empty' }
  | { readonly kind: 'explorer_link' }
  | { readonly kind: 'invalid_indicator_id'; readonly text: string }
  | { readonly kind: 'invalid_slug'; readonly text: string }
  | { readonly host: string; readonly kind: 'other_host' }
  | { readonly kind: 'other_page'; readonly path: string }
  | {
      readonly choices: readonly string[];
      readonly dimension: string;
      readonly kind: 'repeated_dimension';
    };

/** Selections in a pasted link that the tools take as inputs of their own. */
export type DroppedSelection = 'country' | 'time';

/** Outcome of {@link parseDatasetRef}. */
export type DatasetRefResult =
  | { readonly ok: false; readonly problem: DatasetRefProblem }
  | {
      /** Selections that were dropped, for the notice that points at `entities`, `from` and `to`. */
      readonly dropped: readonly DroppedSelection[];
      readonly ok: true;
      readonly ref: DatasetRef;
    };

const SITE_HOST = 'ourworldindata.org';
const API_HOST = 'api.ourworldindata.org';

/**
 * Query parameters that style, filter or download a chart and never select a dataset, in lowercase.
 * Most are documented; the last two rows are ones the site itself puts in links. `version`,
 * `variant` and `entities` are left out: only the search-result endpoint reads them, and `variant`
 * is a dimension of some charts.
 */
const DISPLAY_PARAMETERS: ReadonlySet<string> = new Set([
  ...['tab', 'country', 'time', 'focus', 'region', 'stackmode', 'mapselect', 'overlay', 'facet'],
  ...['zoomtoselection', 'xscale', 'yscale', 'endpointsonly', 'uniformyaxis', 'shownodataarea'],
  ...['globe', 'globerotation', 'globezoom', 'tablefilter', 'tablesearch'],
  ...['csvtype', 'usecolumnshortnames', 'nocache', 'v'],
  ...['year', 'showselectiononlyintable', 'peercountries', 'peercount', 'hidecontrols'],
]);

/** Image parameters (`imWidth`, `imType` and so on) and campaign tags. */
const DISPLAY_PREFIX = /^(im[A-Z]|utm_)/;

const SELECTIONS: ReadonlyMap<string, DroppedSelection> = new Map([
  ['country', 'country'],
  ['time', 'time'],
  ['year', 'time'],
]);

/** The upstream answers a slug of about 1,000 characters with a 500, and one of 300 with a 404. */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,254}$/;
/** A part of a file name's ending: `csv`, or the `metadata` and `json` of `.metadata.json`. */
const FORMAT_PART = /^[a-z][a-z-]*$/i;

/**
 * Read a slug with its view, `indicator:<id>`, a bare indicator ID, or a link to either. Also reads
 * the final URL of a redirected request, so the canonical slug and view come from one place.
 */
export function parseDatasetRef(input: string): DatasetRefResult {
  const text = input.trim();
  if (!text) return failure({ kind: 'empty' });

  const id = /^(?:indicator:\s*)?(\d+)$/i.exec(text)?.[1];
  if (id !== undefined) return indicatorRef(id);
  if (/^indicator:/i.test(text)) return failure({ kind: 'invalid_indicator_id', text });

  const url = toUrl(text);
  if (url) return refFromUrl(url);

  const [, path = '', query = ''] = /^([^?#]*)(?:\?([^#]*))?/.exec(text) ?? [];
  return chartRef(path.replace(/^\/?grapher\//i, ''), new URLSearchParams(query));
}

/** The canonical `dataset` value, which parses back to the same reference. */
export function formatDatasetRef(ref: DatasetRef): string {
  return ref.kind === 'indicator' ? `indicator:${ref.id}` : `${ref.slug}${formatView(ref.view)}`;
}

/** A dimension or a choice as a `dataset` value spells it, ready to be written into one. */
export function spellViewPart(text: string): string {
  return new URLSearchParams([['', text]]).toString().slice(1);
}

/**
 * The public address of a dataset: the chart's page, or the indicator's metadata document, since an
 * indicator has no page of its own.
 */
export function datasetUrl(ref: DatasetRef): string {
  return ref.kind === 'indicator'
    ? `https://${API_HOST}/v1/indicators/${ref.id}.metadata.json`
    : `https://${SITE_HOST}/grapher/${ref.slug}${formatView(ref.view)}`;
}

function formatView(view: ReadonlyMap<string, string>): string {
  return view.size === 0 ? '' : `?${new URLSearchParams([...view])}`;
}

/** Absolute links, and the same links pasted without their scheme. */
function toUrl(text: string): URL | undefined {
  const isLink = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  const isBareLink = /^([a-z0-9-]+\.)*ourworldindata\.org(\/|$)/i.test(text);
  if (!isLink && !isBareLink) return;
  return URL.parse(isLink ? text : `https://${text}`) ?? undefined;
}

function refFromUrl(url: URL): DatasetRefResult {
  const host = url.hostname.replace(/^www\./, '');
  const [section = '', name = '', ...rest] = url.pathname.split('/').filter(Boolean);
  if (host === API_HOST) {
    const [file = '', ...deeper] = rest;
    if (section === 'v1' && name === 'indicators' && file && deeper.length === 0) {
      return indicatorRef(withoutFormat(file));
    }
    return failure({ kind: 'other_page', path: url.pathname });
  }
  if (host !== SITE_HOST) return failure({ host: url.hostname, kind: 'other_host' });
  if (section === 'explorers') return failure({ kind: 'explorer_link' });
  if (section !== 'grapher' || !name || rest.length > 0) {
    return failure({ kind: 'other_page', path: url.pathname });
  }
  return chartRef(name, url.searchParams);
}

function indicatorRef(text: string): DatasetRefResult {
  const id = /^\d{1,15}$/.test(text) ? Number(text) : 0;
  return id > 0
    ? { dropped: [], ok: true, ref: { id, kind: 'indicator' } }
    : failure({ kind: 'invalid_indicator_id', text });
}

function chartRef(path: string, query: URLSearchParams): DatasetRefResult {
  const slug = withoutFormat(path.replace(/\/$/, '')).toLowerCase();
  if (!SLUG.test(slug)) {
    return failure(
      /^\/?explorers\//i.test(path)
        ? { kind: 'explorer_link' }
        : { kind: 'invalid_slug', text: path },
    );
  }

  const dropped = new Set<DroppedSelection>();
  const view = new Map<string, string>();
  for (const [dimension, choice] of query) {
    // A blank value selects nothing, so its parameter counts as unset.
    if (!dimension || !choice) continue;
    const lowercase = dimension.toLowerCase();
    if (DISPLAY_PARAMETERS.has(lowercase) || DISPLAY_PREFIX.test(dimension)) {
      const selection = SELECTIONS.get(lowercase);
      if (selection) dropped.add(selection);
      continue;
    }
    const earlier = view.get(dimension);
    if (earlier !== undefined && earlier !== choice) {
      return failure({ choices: [earlier, choice], dimension, kind: 'repeated_dimension' });
    }
    view.set(dimension, choice);
  }
  const sorted = new Map([...view].sort(([a], [b]) => (a < b ? -1 : 1)));
  return { dropped: [...dropped], ok: true, ref: { kind: 'chart', slug, view: sorted } };
}

/** Takes `.csv`, `.metadata.json` or another of the site's formats off a file name. */
function withoutFormat(file: string): string {
  const parts = file.split('.');
  const last = parts.findLastIndex((part, index) => index === 0 || !FORMAT_PART.test(part));
  return parts.slice(0, last + 1).join('.');
}

function failure(problem: DatasetRefProblem): DatasetRefResult {
  return { ok: false, problem };
}
