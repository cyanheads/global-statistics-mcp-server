/**
 * @fileoverview Describes a dataset without its values: a multi-view chart's choices, coverage,
 * documentation, and the original producers' records.
 * @module mcp-server/tools/definitions/describe-dataset.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { mergeAnnotations } from '@/services/owid/annotations.js';
import { type ChartDescription, getChartService } from '@/services/owid/chart-service.js';
import { creditFor } from '@/services/owid/credit.js';
import { type DatasetDescription, describeDataset } from '@/services/owid/dataset-description.js';
import { DATASET_RECOVERY } from '@/services/owid/dataset-errors.js';
import {
  type ChartRef,
  type DatasetRef,
  datasetUrl,
  formatDatasetRef,
  type IndicatorRef,
  spellViewPart,
} from '@/services/owid/dataset-ref.js';
import { readDatasetInput } from '@/services/owid/dataset-service.js';
import { getIndicatorService } from '@/services/owid/indicator-service.js';
import { type OwidCall, openCall } from '@/services/owid/owid-client.js';
import { describeAnnotations, describeCredit } from '../dataset-fields.js';
import {
  type Documentation,
  describeColumn,
  describeCoverage,
  describeProducers,
  describeView,
  detailLevels,
  documentationOutput,
  renderDocumentation,
} from '../documentation-fields.js';
import {
  joinNotices,
  literal,
  literalList,
  type Notice,
  type NoticeInput,
  notice,
  noticeTrailer,
  renderChartNotice,
  setNotice,
} from '../notice.js';
import { datasetText } from '../text-input.js';

export const describeDatasetTool = tool('globalstats_describe_dataset', {
  title: 'Describe a dataset',
  description:
    "Read a dataset's documentation, without its values. Not needed before an ordinary read: globalstats_get_data already returns each column's definition, unit, period and source. Use it to list a multi-view chart's choices (pass the slug alone), to see every entity, to describe data that can't be re-shared, or for the producers' own records and licences. Set detail to full for which source covers which years and every noted break in method.",
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    dataset: datasetText.describe(
      'The dataset value of a search hit: a chart slug, slug?dimension=choice for one view of a multi-view chart, or indicator:<id>. A chart URL works too. A multi-view slug alone, or with only some dimensions, returns the choices.',
    ),
    detail: z
      .enum(detailLevels)
      .default('summary')
      .describe(
        "full adds key points, processing notes, breaks in method, the producer's own description and complete citations. summary says which of these it leaves out.",
      ),
    include_entities: z
      .boolean()
      .default(false)
      .describe('Add the name, code and kind of every entity. A dataset can have several hundred.'),
  }),
  output: documentationOutput,
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('What to know about this description, or what to do next.'),
  },
  enrichmentTrailer: { notice: noticeTrailer },
  errors: [
    {
      reason: 'invalid_dataset',
      code: JsonRpcErrorCode.ValidationError,
      when: 'dataset is not a chart slug, a chart URL or an indicator ID.',
      recovery: DATASET_RECOVERY.invalid_dataset,
      thrownBy: 'service',
    },
    {
      reason: 'dataset_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No chart has this slug, or no indicator has this ID.',
      recovery: DATASET_RECOVERY.dataset_not_found,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_view',
      code: JsonRpcErrorCode.NotFound,
      when: 'The chart does not publish a dimension, a choice or the combination in dataset.',
      recovery: DATASET_RECOVERY.unknown_view,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Our World in Data is limiting requests.',
      recovery: DATASET_RECOVERY.rate_limited,
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { notices, ref } = readDatasetInput(input.dataset);
    const call = openCall(ctx);
    const read = await (ref.kind === 'chart' ? readChart(ref, call) : readIndicator(ref, call));
    const { description, heading } = read;

    if (!description) {
      setNotice(ctx, [
        ...notices,
        ...read.notices,
        input.include_entities ? 'Entities can be listed once the view is complete.' : undefined,
      ]);
      return { ...heading, credit: describeCredit(creditFor(heading.url, [])) };
    }

    const { columns, columnsWithoutRecord, coverage, isRedistributable } = description;
    const shown = columns.map(({ column }) => column);
    setNotice(ctx, [
      ...notices,
      ...read.notices,
      describeSharing(description, ref),
      describeMissingRecords(description),
      describeYearlyColumns(description),
      describeRespelled(description),
      input.include_entities && coverage && ref.kind === 'chart'
        ? 'A chart can leave out some of the entities its indicators have, so the data tools may not find every name listed here.'
        : undefined,
      input.detail === 'summary' ? describeLeftOut(description) : undefined,
    ]);
    return {
      ...heading,
      ...(isRedistributable !== undefined && { redistributable: isRedistributable }),
      ...(coverage && { coverage: describeCoverage(coverage) }),
      columns: columns.map((column) => describeColumn(column, input.detail)),
      ...(columnsWithoutRecord.length > 0 && { columnsWithoutRecord: [...columnsWithoutRecord] }),
      ...(input.detail === 'full' && {
        annotations: describeAnnotations(mergeAnnotations(shown)),
      }),
      producers: describeProducers(description),
      ...(input.include_entities &&
        coverage && { entities: coverage.entities.map((entity) => ({ ...entity })) }),
      credit: describeCredit(creditFor(heading.url, shown)),
    };
  },

  format: (result) => [{ type: 'text', text: renderDocumentation(result) }],
});

type Heading = Pick<
  Documentation,
  'dataset' | 'note' | 'redirectedFrom' | 'subtitle' | 'title' | 'url' | 'view'
>;

/** What was read of a dataset. There is no `description` while a view is incomplete. */
interface ReadDataset {
  readonly description?: DatasetDescription;
  readonly heading: Heading;
  readonly notices: readonly NoticeInput[];
}

/** Reads a chart, and the record of each indicator behind it once its view is complete. */
async function readChart(requested: ChartRef, call: OwidCall): Promise<ReadDataset> {
  const chart = await getChartService().describe(requested, call);
  const { note, redirectedFrom, ref, subtitle, title } = chart;
  const view = describeView(chart);
  const heading = {
    ...addressOf(ref),
    ...(redirectedFrom !== undefined && { redirectedFrom }),
    title,
    ...(subtitle !== undefined && { subtitle }),
    ...(note !== undefined && { note }),
    ...(view && { view }),
  };
  if (!chart.isComplete) {
    return {
      heading,
      notices: [
        ...chart.notices.map(renderChartNotice),
        ...describeUnset(chart),
        describeOmittedChoices(chart),
      ],
    };
  }

  const ids = chart.columns.flatMap(({ column: { indicatorId, role } }) =>
    role === 'label' || indicatorId === undefined ? [] : [indicatorId],
  );
  const { records } = await getIndicatorService().records(ids, call);
  return {
    description: describeDataset(chart.columns, records),
    heading,
    notices: [
      ...chart.notices.map(renderChartNotice),
      describeOmittedChoices(chart),
      ...(chart.hasOriginalTimes
        ? [
            notice`One of these columns may be fixed at a single time, and nothing here says which. Its name in the data tools then has that time added, as in ${literal('name__in_2020')}, and coverage can be wider than the rows they return.`,
          ]
        : []),
    ],
  };
}

async function readIndicator(ref: IndicatorRef, call: OwidCall): Promise<ReadDataset> {
  const record = await getIndicatorService().record(ref.id, call);
  return {
    description: describeDataset([record], new Map([[ref.id, record]])),
    heading: { ...addressOf(ref), title: record.column.title },
    notices: [],
  };
}

function addressOf(ref: DatasetRef): { readonly dataset: string; readonly url: string } {
  return { dataset: formatDatasetRef(ref), url: datasetUrl(ref) };
}

/** Tells callers when narrowing left out choices that passing the bare slug would list. */
function describeOmittedChoices({ hasOmittedChoices, ref }: ChartDescription): Notice | undefined {
  if (!hasOmittedChoices) return;
  return notice`Some view choices are left out because they are not published with the parts already chosen. Pass ${literal(ref.slug)} alone to list all of them.`;
}

/** Shows how to finish an incomplete view. Dimensions that couldn't be listed have a notice already. */
function describeUnset({
  allCombinationsPublished,
  ref,
  unset,
}: Extract<ChartDescription, { isComplete: false }>): readonly NoticeInput[] {
  if (unset.length === 0) return [];
  const dataset = formatDatasetRef(ref);
  const missing = unset.map(({ dimension }) => `${spellViewPart(dimension)}=…`).join('&');
  const separator = ref.view.size === 0 ? '?' : '&';
  const template = `${dataset}${separator}${missing}`;
  const caveat = allCombinationsPublished ? '' : ' Not every combination is published.';
  return [
    notice`This chart holds several datasets, one for each view. To pick one, pass ${literal(template)} with one of the listed choices in place of each ….${caveat}`,
  ];
}

/** What is still open to a caller when the values can't be re-shared. */
function describeSharing(
  { sharing: { allowed, forbidden }, ...description }: DatasetDescription,
  ref: DatasetRef,
): Notice | undefined {
  if (forbidden.length === 0) return;
  const isWhole = forbidden.length === countValueColumns(description);
  const values = isWhole ? 'the values' : notice`the values of ${literalList(forbidden)}`;
  const source =
    ref.kind === 'chart'
      ? 'View the chart at url, or go to the original producers listed here.'
      : 'Go to the original producers listed here.';
  return joinNotices([
    notice`The data tools cannot return this dataset, because its producer does not let Our World in Data re-share ${values}.`,
    source,
    allowed.length === 0
      ? undefined
      : notice`These columns can still be read, each by passing its indicator as dataset: ${literalList(allowed)}.`,
  ]);
}

function describeMissingRecords(description: DatasetDescription): Notice | undefined {
  const missing = description.columnsWithoutRecord.length;
  if (missing === 0) return;
  return notice`The indicator records of ${missing} of ${countValueColumns(description)} columns, listed in columnsWithoutRecord, could not be read. coverage, redistributable, producers and any entities leave them out. If one is a projection, its name in the data tools ends in ${literal('__projected')}. credit still names the producers the chart cites for them. A later call may find the records.`;
}

function countValueColumns({ columns }: Pick<DatasetDescription, 'columns'>): number {
  return columns.filter(({ column }) => column.role !== 'label').length;
}

function describeYearlyColumns({ yearlyAmongFiner }: DatasetDescription): Notice | undefined {
  if (yearlyAmongFiner.length === 0) return;
  return notice`coverage counts only the columns whose times are finer than a year. These have yearly values, which the data tools repeat from row to row: ${literalList(yearlyAmongFiner)}.`;
}

function describeRespelled({ respelled }: DatasetDescription): Notice | undefined {
  if (respelled.length === 0) return;
  return notice`The data tools may spell these column names differently, and globalstats_get_data lists the ones it takes: ${literalList(respelled)}.`;
}

/** Names what `summary` left out of this dataset's documentation, and nothing it doesn't have. */
function describeLeftOut({ columns }: DatasetDescription): string | undefined {
  const noteCount = mergeAnnotations(columns.map(({ column }) => column)).length;
  const leftOut = [
    ...(columns.some(({ keyPoints }) => keyPoints) ? ['key points'] : []),
    ...(columns.some(({ processing }) => processing) ? ['processing notes'] : []),
    ...(noteCount > 0
      ? [`${noteCount} ${noteCount === 1 ? 'note' : 'notes'} on breaks in method`]
      : []),
    ...(columns.some(({ producerDescription }) => producerDescription)
      ? ["the producer's own description"]
      : []),
    ...(columns.some(({ fullCitation }) => fullCitation) ? ['complete citations'] : []),
  ];
  if (leftOut.length === 0) return;
  return `Left out of this summary: ${leftOut.join(', ')}. Set detail to full to read them.`;
}
