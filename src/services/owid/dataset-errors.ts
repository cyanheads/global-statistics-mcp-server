/**
 * @fileoverview Builds every error a dataset read can end in. Messages are this server's own and
 * carry what the recovery refers to, since some clients see only the text; `data` holds the same
 * values as fields. The original failure goes in `cause`, which stays in the log.
 *
 * Values a caller sends back (slugs, choices, columns, names, URLs) are passed as `literals`.
 * Without that, `content[]` escapes their underscores and the copied value no longer matches. Every
 * occurrence of a literal is shown as code, so where titles stand beside the values, a plain word
 * such as `wind` is left out: it needs no marks, and would get them inside "Solar and wind" too.
 * @module services/owid/dataset-errors
 */

import {
  forbidden,
  JsonRpcErrorCode,
  McpError,
  notFound,
  rateLimited as rateLimitedError,
  requestCancelled,
  serializationError,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';

/**
 * The recovery text of each reason. A tool that declares one of these in its `errors[]` uses the
 * same text, so a failure reads alike wherever it is raised.
 */
export const DATASET_RECOVERY = {
  invalid_dataset:
    'Pass the dataset value of a globalstats_search_charts or globalstats_search_indicators hit, a chart URL from ourworldindata.org/grapher, or indicator:<id>.',
  dataset_not_found:
    'Find the current dataset value with globalstats_search_charts, or with globalstats_search_indicators for an indicator.',
  view_required:
    'Add one of the choices in this message for each unset dimension, as slug?dimension=choice, or take the dataset value from a globalstats_search_charts hit.',
  unknown_view:
    'Take the dataset value from a globalstats_search_charts hit, or call globalstats_describe_dataset with the slug alone for its dimensions and choices. A chart with one view takes its slug alone.',
  not_redistributable:
    'Call globalstats_describe_dataset for its definition, its producers and any column that can still be read, or find another dataset with globalstats_search_charts. A person can view a chart at the URL in this message.',
  dataset_too_large:
    'If it has several columns, call globalstats_describe_dataset and read one through its own indicator. Otherwise download the file from the URL in this message.',
  unknown_column:
    "Use one of the column names in this message; globalstats_describe_dataset gives each one's title and unit.",
  invalid_time:
    'Write times the way this message shows, or as a longer period such as a year. A start must not be later than its end.',
  no_entities_matched:
    'Use a name suggested in this message, or call globalstats_describe_dataset with include_entities for the full list.',
  rate_limited: 'Wait for the retry time given here, then repeat the same call.',
} as const;

/** `data.reason` of the errors a tool declares. */
export type DatasetErrorReason = keyof typeof DATASET_RECOVERY;

/** One choice of a dimension, as the `dataset` string spells it. */
export interface DimensionChoice {
  readonly title?: string | undefined;
  readonly value: string;
}

/** A dimension of a multi-view chart, with everything it can be set to. */
export interface DimensionChoices {
  readonly choices: readonly DimensionChoice[];
  readonly dimension: string;
  readonly title?: string | undefined;
}

/** Why a view isn't one the chart publishes. */
export type ViewProblem =
  /** The chart has dimensions, and this isn't one of them. */
  | {
      readonly kind: 'unknown_dimension';
      readonly dimension: string;
      readonly dimensions: readonly string[];
    }
  /** The dimension exists, and this isn't one of its choices. */
  | {
      readonly kind: 'unknown_choice';
      readonly dimension: string;
      readonly value: string;
      readonly choices: readonly DimensionChoice[];
    }
  /** Every part is valid, and the chart doesn't publish them together. */
  | {
      readonly closest?: readonly string[];
      readonly kind: 'unpublished_combination';
      readonly view: string;
    }
  /** The upstream didn't echo the parameter, as when a single-view chart is given one. */
  | { readonly kind: 'ignored_parameter'; readonly parameter: string };

/** Why a time can't be used. */
export type UnusableTime =
  | {
      readonly input: string;
      readonly kind: 'finer_than_dataset' | 'impossible_date' | 'malformed';
    }
  | { readonly from: string; readonly kind: 'reversed'; readonly to: string }
  /** Change was to be measured from a time that isn't before the one ranked at. */
  | { readonly changeFrom: string; readonly kind: 'not_earlier'; readonly time: string };

/** A name that matched nothing, with the dataset's nearest ones, likeliest first. */
export interface UnmatchedName {
  readonly input: string;
  readonly suggestions: readonly string[];
}

/** `detail` is a sentence for a case worth naming, such as an explorer link. */
export function invalidDataset(input: string, detail?: string): McpError {
  const message = `"${input}" is not a chart slug, a chart URL or an indicator ID.`;
  return validationError(
    detail === undefined ? message : `${message} ${detail}`,
    declared('invalid_dataset', { dataset: input }),
    { literals: [input, 'indicator:<id>'] },
  );
}

/** @param dataset - The canonical value: a slug, or `indicator:<id>`. */
export function datasetNotFound(dataset: string): McpError {
  return notFound(
    `Our World in Data has no chart or indicator ${dataset}.`,
    declared('dataset_not_found', { dataset }),
    { literals: [dataset] },
  );
}

/**
 * @param unset - Each unset dimension. Empty when the chart is known to have several views and its
 *   dimensions could not be listed.
 */
export function viewRequired(slug: string, unset: readonly DimensionChoices[]): McpError {
  const missing =
    unset.length === 0
      ? 'Its dimensions could not be listed.'
      : `Unset: ${unset.map(describeDimension).join('; ')}.`;
  return validationError(
    `The chart ${slug} holds several datasets, one for each view. ${missing}`,
    declared('view_required', { dataset: slug, unset }),
    {
      literals: withoutPlainWords([
        slug,
        ...unset.flatMap(({ dimension, choices }) => [dimension, ...choices.map((c) => c.value)]),
      ]),
    },
  );
}

/** Reports every problem at once, so a view with two mistakes takes one correction. */
export function unknownView(slug: string, problems: readonly ViewProblem[]): McpError {
  const described = problems.map((problem) => describeViewProblem(slug, problem));
  return notFound(
    described.map(({ sentence }) => sentence).join(' '),
    declared('unknown_view', { dataset: slug, problems }),
    { literals: withoutPlainWords([slug, ...described.flatMap(({ literals }) => literals)]) },
  );
}

/** @param url - A page where the chart or its source can be viewed. */
export function notRedistributable(dataset: string, url: string): McpError {
  return forbidden(
    `The producer of ${dataset} does not let Our World in Data re-share its values. See ${url}`,
    declared('not_redistributable', { dataset, url }),
    { literals: [dataset, url] },
  );
}

/** @param url - The file itself, for the caller to download. */
export function datasetTooLarge(dataset: string, url: string, limitBytes: number): McpError {
  return validationError(
    `${dataset} is over ${Math.round(limitBytes / 1_048_576)} MB, the most this server downloads for one dataset. The file is at ${url}`,
    declared('dataset_too_large', { dataset, url, limitBytes }),
    { literals: [dataset, url] },
  );
}

/** @param columns - Every column the dataset has. */
export function unknownColumn(
  dataset: string,
  unknown: readonly string[],
  columns: readonly string[],
): McpError {
  return validationError(
    `${dataset} has no column ${unknown.join(', ')}. Its columns: ${columns.join(', ')}.`,
    declared('unknown_column', { dataset, unknown, columns }),
    { literals: [dataset, ...unknown, ...columns] },
  );
}

/** @param example - A time as this dataset writes it. */
export function invalidTime(problem: UnusableTime, example: string): McpError {
  return validationError(
    `${describeUnusableTime(problem)} This dataset writes times like ${example}.`,
    declared('invalid_time', { problem, example }),
    { literals: [...timesIn(problem), example] },
  );
}

function timesIn(problem: UnusableTime): readonly string[] {
  switch (problem.kind) {
    case 'reversed':
      return [problem.from, problem.to];
    case 'not_earlier':
      return [problem.changeFrom, problem.time];
    default:
      return [problem.input];
  }
}

/** @param names - Every entity the caller named. */
export function noEntitiesMatched(dataset: string, names: readonly UnmatchedName[]): McpError {
  const unmatched = names.map(({ input, suggestions }) => ({ input, suggestions }));
  const described = unmatched.map(({ input, suggestions }) =>
    suggestions.length === 0
      ? `"${input}": nothing similar.`
      : `"${input}": did you mean ${suggestions.map((name) => `"${name}"`).join(' or ')}?`,
  );
  return notFound(
    `None of the named entities is in ${dataset}. ${described.join(' ')}`,
    declared('no_entities_matched', { dataset, unmatched }),
    {
      literals: [
        dataset,
        ...unmatched.flatMap(({ input, suggestions }) => [input, ...suggestions]),
      ],
    },
  );
}

/**
 * @param retryAfterSeconds - The upstream's own wait. When it gave none, the message suggests one
 *   and `data` leaves it out, so a suggestion never passes for the upstream's figure.
 */
export function rateLimited(retryAfterSeconds?: number, cause?: unknown): McpError {
  const wait =
    retryAfterSeconds === undefined
      ? 'It gave no retry time; wait 60 seconds.'
      : `Retry after ${retryAfterSeconds} seconds.`;
  return rateLimitedError(
    `Our World in Data is limiting requests. ${wait}`,
    declared('rate_limited', {
      retryable: true,
      ...(retryAfterSeconds !== undefined && { retryAfter: retryAfterSeconds }),
    }),
    { cause },
  );
}

/** The caller went away. Never retried, and never reported as a timeout. */
export function callCancelled(cause?: unknown): McpError {
  return requestCancelled('The call was cancelled.', undefined, { cause });
}

/** The wait ran out. @param seconds - How long it was. */
export function timedOut(seconds: number, cause?: unknown): McpError {
  return timeout(
    `Our World in Data did not deliver the data within ${seconds} seconds.`,
    { retryable: true },
    { cause },
  );
}

/**
 * The upstream can't be used right now, or sent something that isn't what it documents.
 *
 * @param problem - A full sentence.
 * @param options.retryable - False when repeating the request can't help.
 * @param options.retryAfterSeconds - The upstream's own wait, when it gave one.
 */
export function sourceUnavailable(
  problem: string,
  url: string,
  options: {
    readonly cause?: unknown;
    readonly retryable?: boolean;
    readonly retryAfterSeconds?: number;
  } = {},
): McpError {
  const { cause, retryable = true, retryAfterSeconds } = options;
  return serviceUnavailable(
    `${problem} The request was for ${url}`,
    {
      url,
      retryable,
      ...(retryAfterSeconds !== undefined && { retryAfter: retryAfterSeconds }),
    },
    { cause, literals: [url] },
  );
}

/** For a `forbidden` answer whose body is HTML: the edge refused the request, whatever it asked for. */
export function requestBlocked(url: string): McpError {
  return sourceUnavailable(
    'Our World in Data refused the request itself, which says nothing about the dataset.',
    url,
    { retryable: false },
  );
}

/**
 * The upstream's file breaks a rule every dataset keeps, so none of it is served. Asking again gets
 * the same file.
 *
 * @param problem - A full sentence that quotes nothing from the file.
 * @param found - What was found, for the log.
 */
export function datasetUnreadable(dataset: string, problem: string, found: unknown): McpError {
  return serializationError(
    `The file Our World in Data has for ${dataset} cannot be read. ${problem}`,
    { dataset, retryable: false },
    { cause: found, literals: [dataset] },
  );
}

const SOURCE_FAILURES: ReadonlySet<JsonRpcErrorCode> = new Set([
  JsonRpcErrorCode.NotFound,
  JsonRpcErrorCode.RateLimited,
  JsonRpcErrorCode.SerializationError,
  JsonRpcErrorCode.ServiceUnavailable,
  JsonRpcErrorCode.Timeout,
]);

/**
 * Whether a failure is the upstream's, so that a result can go on without the part it was for. A
 * cancelled call and a fault of this server's own are not, and must be thrown on.
 */
export function isSourceFailure(error: unknown): error is McpError {
  return error instanceof McpError && SOURCE_FAILURES.has(error.code);
}

/** Drops the values that Markdown leaves as they are. */
function withoutPlainWords(values: readonly string[]): readonly string[] {
  return values.filter((value) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(value));
}

function declared(reason: DatasetErrorReason, fields: Record<string, unknown>) {
  return { ...fields, reason, recovery: { hint: DATASET_RECOVERY[reason] } };
}

function describeDimension({ dimension, title, choices }: DimensionChoices): string {
  return `${dimension}${titled(title)}, one of ${describeChoices(choices)}`;
}

function describeChoices(choices: readonly DimensionChoice[]): string {
  return choices.map(({ value, title }) => `${value}${titled(title)}`).join(', ');
}

function titled(title: string | undefined): string {
  return title === undefined ? '' : ` (${title})`;
}

function describeViewProblem(
  slug: string,
  problem: ViewProblem,
): { literals: readonly string[]; sentence: string } {
  switch (problem.kind) {
    case 'unknown_dimension':
      return {
        sentence: `The chart ${slug} has no dimension ${problem.dimension}. Its dimensions: ${problem.dimensions.join(', ')}.`,
        literals: [problem.dimension, ...problem.dimensions],
      };
    case 'unknown_choice':
      return {
        sentence: `The dimension ${problem.dimension} of the chart ${slug} has no choice ${problem.value}. Its choices: ${describeChoices(problem.choices)}.`,
        literals: [problem.dimension, problem.value, ...problem.choices.map((c) => c.value)],
      };
    case 'unpublished_combination': {
      const closest = problem.closest ?? [];
      const suggestions =
        closest.length > 0 ? ` Closest published views: ${closest.join(', ')}.` : '';
      return {
        sentence: `The chart ${slug} does not publish the combination ${problem.view}.${suggestions}`,
        literals: [problem.view, ...closest],
      };
    }
    case 'ignored_parameter':
      return {
        sentence: `The chart ${slug} does not take ${problem.parameter}.`,
        literals: [problem.parameter],
      };
  }
}

function describeUnusableTime(problem: UnusableTime): string {
  switch (problem.kind) {
    case 'finer_than_dataset':
      return `"${problem.input}" is finer than this dataset.`;
    case 'impossible_date':
      return `"${problem.input}" is not on the calendar.`;
    case 'malformed':
      return `"${problem.input}" is not a time.`;
    case 'reversed':
      return `The start "${problem.from}" is later than the end "${problem.to}".`;
    case 'not_earlier':
      return `change_from "${problem.changeFrom}" is not before "${problem.time}", the time ranked at.`;
  }
}
