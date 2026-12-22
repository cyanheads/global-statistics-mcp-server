/**
 * @fileoverview Who to credit for a result: Our World in Data and every original producer.
 * @module services/owid/credit
 */

const PUBLISHER = 'Our World in Data';

/** One wording of the credit and the columns it covers. */
export interface Citation {
  readonly columns: readonly string[];
  readonly text: string;
}

/** The credit block every data result carries. */
export interface Credit {
  readonly citations: readonly Citation[];
  readonly license: 'CC BY 4.0';
  readonly publisher: typeof PUBLISHER;
  readonly url: string;
}

/** The parts of an indicator record that name its producers, as the upstream spells them. */
export interface IndicatorSources {
  /** `presentation.attribution`: a ready-made credit that replaces the rest. */
  readonly attribution?: string | undefined;
  readonly origins?:
    | readonly {
        readonly attribution?: string | undefined;
        readonly datePublished?: string | undefined;
        readonly producer?: string | undefined;
        readonly title?: string | undefined;
        readonly urlMain?: string | undefined;
      }[]
    | undefined;
  readonly processingLevel?: string | undefined;
  /** `source.name`, on older records. */
  readonly sourceName?: string | undefined;
}

/** The clause that names every producer; the dataset title and reference list follow it. */
const OPENING_CLAUSE = /^.*?\b(?:processing|processed) by Our World in Data/s;

/**
 * A chart column's credit, cut from its `citationLong`. The short citation isn't used, because it
 * can shorten the list of producers to "and other sources". A citation without the usual clause is
 * returned whole.
 */
export function citationFromChart(citationLong: string): string {
  return (OPENING_CLAUSE.exec(citationLong)?.[0] ?? citationLong).trim();
}

/**
 * An indicator's credit in the wording a chart column would carry, or `undefined` when the record
 * names no producer.
 */
export function citationFromIndicator(sources: IndicatorSources): string | undefined {
  const names = sources.attribution
    ? [sources.attribution]
    : [sources.sourceName, ...(sources.origins ?? []).map(originName)];
  const text = [...new Set(names.filter(Boolean))].join('; ');
  if (!text) return;
  if (text.toLowerCase() === PUBLISHER.toLowerCase()) return text;
  return `${text} – ${processingPhrase(sources.processingLevel)} by ${PUBLISHER}`;
}

/**
 * The credit for a result, from the columns it shows. Columns with the same wording share one
 * citation. A column that has none, such as the one naming a pinned value's original year, is left
 * out.
 */
export function creditFor(
  url: string,
  columns: readonly { readonly citation?: string; readonly name: string }[],
): Credit {
  const columnsByText = new Map<string, string[]>();
  for (const { citation, name } of columns) {
    if (!citation) continue;
    const covered = columnsByText.get(citation);
    if (covered) covered.push(name);
    else columnsByText.set(citation, [name]);
  }
  return {
    citations: [...columnsByText].map(([text, names]) => ({ columns: names, text })),
    license: 'CC BY 4.0',
    publisher: PUBLISHER,
    url,
  };
}

function originName(origin: NonNullable<IndicatorSources['origins']>[number]): string | undefined {
  if (origin.attribution) return origin.attribution;
  const name = origin.producer || origin.title || origin.urlMain;
  const year = /^\d{4}/.exec(origin.datePublished ?? '')?.[0];
  return name && year ? `${name} (${year})` : name;
}

function processingPhrase(level: string | undefined): string {
  return level === 'major' || level === 'minor' ? `with ${level} processing` : 'processed';
}
