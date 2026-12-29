/**
 * @fileoverview The output of `globalstats_describe_dataset`: its schema, the builders that fill it,
 * and how it reads in `content[]`.
 * @module mcp-server/tools/documentation-fields
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  escapeMarkdownInline,
  type MarkdownBuilder,
  markdown,
  markdownLink,
} from '@cyanheads/mcp-ts-core/utils';
import type { ChartDescription } from '@/services/owid/chart-service.js';
import type { DatasetDescription, DescribedColumn } from '@/services/owid/dataset-description.js';
import { spellViewPart } from '@/services/owid/dataset-ref.js';
import type { Coverage } from '@/services/owid/indicator-service.js';
import type { EntityKind } from '@/services/owid/regions.js';
import {
  annotationsField,
  creditField,
  dataFields,
  entityFields,
  headingFields,
  kindText,
  renderAnnotations,
  renderCredit,
  renderHeading,
} from './dataset-fields.js';
import { code, codeList, labeled } from './markdown-fields.js';

/** How much a caller asked for. */
export const detailLevels = ['summary', 'full'] as const;

/** One of {@link detailLevels}. */
export type DetailLevel = (typeof detailLevels)[number];

const viewField = z
  .object({
    complete: z
      .boolean()
      .describe('False while a dimension is unset. There is then no single dataset to describe.'),
    dimensions: z
      .array(
        z
          .object({
            name: z.string().describe('The dimension, spelled as dataset takes it.'),
            title: z.string().optional().describe('What the dimension is called on the chart.'),
            selected: z
              .string()
              .optional()
              .describe('Its choice in this dataset. Absent while it is unset.'),
            choices: z
              .array(
                z
                  .object({
                    name: z.string().describe('The choice, spelled as dataset takes it.'),
                    title: z.string().optional().describe('What it is called on the chart.'),
                  })
                  .describe('A choice the dimension can be set to.'),
              )
              .describe(
                'Choices published with the other selected parts, or all choices when no other part is selected. A notice says when choices are left out.',
              ),
          })
          .describe('A part of the view that has to be chosen.'),
      )
      .describe('Every dimension of the chart. Empty when they could not be listed.'),
  })
  .describe(
    'The view of a chart that holds several datasets. A dataset value joins its parts as slug?dimension=choice&dimension=choice. Absent for an indicator, for a chart with one view, and when the view could not be checked.',
  );

const coverageField = z
  .object({
    timeKind: dataFields.timeKind,
    first: z.string().optional().describe('First time with a value.'),
    last: z.string().optional().describe('Last time with a value.'),
    timeCount: z.number().describe('Different times with a value.'),
    entityCount: z.number().describe('Entities of every kind.'),
    countriesCount: z
      .number()
      .describe('Entities that are countries or territories, former ones included.'),
    aggregatesCount: z
      .number()
      .describe(
        'Entities that are groups of countries, such as World, continents and income groups.',
      ),
    otherCount: z
      .number()
      .describe('Entities that are neither, such as US states, or not known to be groups.'),
  })
  .describe(
    'Times and entities that the indicators behind the columns have values for. A chart can leave some of them out, and not every entity has a value at every time. Labels and the columns in columnsWithoutRecord are not counted.',
  );

const columnsField = z
  .array(
    z
      .object({
        name: z
          .string()
          .describe(
            'Name of the column in the data tools. A notice says when they can spell it differently.',
          ),
        title: z.string().describe('What the column is called. Titles can repeat.'),
        unit: z.string().optional().describe('Unit of the values. Absent when none is given.'),
        type: z.enum(['number', 'text']).describe('What the values are.'),
        isProjection: z
          .boolean()
          .optional()
          .describe('True for projections, false for observations. Absent when it is not known.'),
        isLabel: z
          .boolean()
          .optional()
          .describe(
            "True for a column that repeats a fact about each entity, such as its world region. The data tools leave it out unless it is named. Absent on the dataset's own values.",
          ),
        indicator: z
          .string()
          .optional()
          .describe('The indicator behind the column, which can be passed as dataset.'),
        description: z.string().optional().describe('Definition of what is measured.'),
        timespan: z.string().optional().describe('Period the source covers.'),
        lastUpdated: z.string().optional().describe('When the source was last updated.'),
        nextUpdate: z.string().optional().describe('When the next update is expected.'),
        annotationCount: z
          .number()
          .optional()
          .describe('Notes on breaks in method, listed when detail is full. Absent when none.'),
        keyPoints: z
          .string()
          .optional()
          .describe('With detail full: what to know when reading the values.'),
        processing: z
          .string()
          .optional()
          .describe(
            'With detail full: how the values were made, such as which source covers which years.',
          ),
        producerDescription: z
          .string()
          .optional()
          .describe("With detail full: the original producer's own description."),
        citation: z.string().optional().describe('With detail full: the complete citation.'),
      })
      .describe('A column of the dataset.'),
  )
  .describe('Every column of the dataset. Absent while view.complete is false.');

const producersField = z
  .array(
    z
      .object({
        producer: z.string().optional().describe('Who produced the data.'),
        title: z.string().optional().describe('What the producer calls it.'),
        citation: z.string().optional().describe('How the producer asks to be cited.'),
        url: z
          .string()
          .optional()
          .describe('Where the producer has it. Older records can have other text here.'),
        license: z
          .object({
            name: z.string().optional().describe('Name of the licence.'),
            url: z.string().optional().describe('Where to read the licence.'),
          })
          .optional()
          .describe("Terms of the producer's data."),
        published: z.string().optional().describe('When the producer published it.'),
        accessed: z.string().optional().describe('When Our World in Data retrieved it.'),
        columns: z
          .array(z.string().describe('A column name.'))
          .describe('Names of the columns it is behind.'),
      })
      .describe('A source the data comes from.'),
  )
  .describe("The original producers' own records of the data.");

const entitiesField = z
  .array(
    z
      .object({
        name: z.string().describe('Name, as the data tools take it.'),
        code: z.string().optional().describe('ISO alpha-3 or OWID_ code.'),
        kind: z
          .enum(['aggregate', 'country', 'other'])
          .describe(
            'country, also for a state that no longer exists (isFormer), aggregate for a group of countries such as World, or other.',
          ),
        isFormer: entityFields.isFormer,
      })
      .describe('An entity.'),
  )
  .describe(
    'With include_entities: every entity that the indicators behind the columns have values for. A chart can leave some of them out.',
  );

/** The tool's output schema. */
export const documentationOutput = z.object({
  ...headingFields,
  dataset: z
    .string()
    .describe(
      'The dataset described. The other globalstats tools take it as is, unless view.complete is false.',
    ),
  redistributable: z
    .boolean()
    .optional()
    .describe(
      'False when a producer does not let Our World in Data re-share the values, so that the data tools cannot return them. True does not mean that they are free to reuse: license in producers has the terms. Absent when it is not known for every column.',
    ),
  view: viewField.optional(),
  coverage: coverageField.optional(),
  columns: columnsField.optional(),
  columnsWithoutRecord: z
    .array(z.string().describe('A column name.'))
    .optional()
    .describe(
      'Columns whose indicator record could not be read. coverage, redistributable and producers say nothing about them.',
    ),
  annotations: annotationsField.optional(),
  producers: producersField.optional(),
  entities: entitiesField.optional(),
  credit: creditField,
});

/** A dataset's documentation as the tool returns it. */
export type Documentation = z.infer<typeof documentationOutput>;

/** Fills `view` for a multi-view chart. `undefined` for a chart with one view. */
export function describeView({
  dimensions,
  isComplete,
  ref,
}: ChartDescription): Documentation['view'] {
  if (isComplete && dimensions.length === 0) return;
  return {
    complete: isComplete,
    dimensions: dimensions.map(({ choices, dimension, title }) => {
      const selected = ref.view.get(dimension);
      return {
        name: spellViewPart(dimension),
        ...(title !== undefined && { title }),
        ...(selected !== undefined && { selected: spellViewPart(selected) }),
        choices: choices.map((choice) => ({
          name: spellViewPart(choice.value),
          ...(choice.title !== undefined && { title: choice.title }),
        })),
      };
    }),
  };
}

/** Fills `coverage`. */
export function describeCoverage({ entities, timeAxis }: Coverage): Documentation['coverage'] {
  const [first, last] = [timeAxis.periods[0], timeAxis.periods.at(-1)];
  const countOf = (kind: EntityKind) => entities.filter((entity) => entity.kind === kind).length;
  return {
    timeKind: timeAxis.kind,
    ...(first && { first: first.label }),
    ...(last && { last: last.label }),
    timeCount: timeAxis.periods.length,
    entityCount: entities.length,
    countriesCount: countOf('country'),
    aggregatesCount: countOf('aggregate'),
    otherCount: countOf('other'),
  };
}

/** Fills one of `columns`. */
export function describeColumn(
  { column, isProjection, nextUpdate, ...texts }: DescribedColumn,
  detail: DetailLevel,
): NonNullable<Documentation['columns']>[number] {
  const { annotations, description, indicatorId, lastUpdated, name, role, timespan, title, unit } =
    column;
  const { fullCitation, keyPoints, processing, producerDescription } = texts;
  return {
    name,
    title,
    ...(unit !== undefined && { unit }),
    type: column.valueType,
    ...(isProjection !== undefined && { isProjection }),
    ...(role === 'label' && { isLabel: true }),
    ...(indicatorId !== undefined && { indicator: `indicator:${indicatorId}` }),
    ...(description !== undefined && { description }),
    ...(timespan !== undefined && { timespan }),
    ...(lastUpdated !== undefined && { lastUpdated }),
    ...(nextUpdate !== undefined && { nextUpdate }),
    ...(annotations.length > 0 && { annotationCount: annotations.length }),
    ...(detail === 'full' && {
      ...(keyPoints !== undefined && { keyPoints }),
      ...(processing !== undefined && { processing }),
      ...(producerDescription !== undefined && { producerDescription }),
      ...(fullCitation !== undefined && { citation: fullCitation }),
    }),
  };
}

/** Fills `producers`. */
export function describeProducers({ producers }: DatasetDescription): Documentation['producers'] {
  return producers.map(({ columns, ...producer }) => ({ ...producer, columns: [...columns] }));
}

/** Renders the whole result. */
export function renderDocumentation(result: Documentation): string {
  const text = markdown();
  renderHeading(text, result, labeled('Redistributable', result.redistributable));
  renderView(text, result.view);
  renderCoverage(text, result.coverage);
  renderColumns(text, result);
  if (result.annotations?.length === 0) {
    text.h3('Notes on comparability').paragraph('The source has none.');
  } else if (result.annotations) {
    renderAnnotations(text, result.annotations);
  }
  renderProducers(text, result.producers);
  renderEntities(text, result.entities);
  renderCredit(text, result.credit);
  return text.build();
}

function renderView(text: MarkdownBuilder, view: Documentation['view']): void {
  if (!view) return;
  text.h3('View').list(labeled('Complete', view.complete));
  for (const { choices, name, selected, title } of view.dimensions) {
    text
      .h4(`Dimension ${code(name)}`)
      .list([...labeled('Title', title), ...labeled('Selected', selected, code)])
      .paragraph(`**Choices:** ${choices.length}`)
      .list(
        choices.map((choice) =>
          choice.title === undefined
            ? code(choice.name)
            : `${code(choice.name)}: ${escapeMarkdownInline(choice.title)}`,
        ),
      );
  }
}

function renderCoverage(text: MarkdownBuilder, coverage: Documentation['coverage']): void {
  if (!coverage) return;
  text
    .h3('Coverage of the indicators')
    .list(
      [
        labeled('Time unit', coverage.timeKind),
        labeled('First time', coverage.first),
        labeled('Last time', coverage.last),
        labeled('Times', coverage.timeCount),
        labeled('Entities', coverage.entityCount),
        labeled('Countries', coverage.countriesCount),
        labeled('Aggregates', coverage.aggregatesCount),
        labeled('Other entities', coverage.otherCount),
      ].flat(),
    );
}

function renderColumns(
  text: MarkdownBuilder,
  { columns, columnsWithoutRecord }: Documentation,
): void {
  if (!columns) return;
  text.h3('Columns').list(labeled('Columns without a record', columnsWithoutRecord, codeList));
  for (const column of columns) {
    text
      .h4(code(column.name))
      .list(
        [
          labeled('Title', column.title),
          labeled('Definition', column.description),
          labeled('Unit', column.unit),
          labeled('Type', column.type),
          labeled('Projection', column.isProjection),
          labeled('Label', column.isLabel),
          labeled('Indicator', column.indicator, code),
          labeled('Period', column.timespan),
          labeled('Last updated', column.lastUpdated),
          labeled('Next update', column.nextUpdate),
          labeled('Notes on comparability', column.annotationCount),
          labeled('Citation', column.citation),
        ].flat(),
      );
    renderLongText(text, 'Key points', column.keyPoints);
    renderLongText(text, 'Processing', column.processing);
    renderLongText(text, "Producer's description", column.producerDescription);
  }
}

function renderProducers(text: MarkdownBuilder, producers: Documentation['producers']): void {
  if (!producers || producers.length === 0) return;
  text.h3('Original producers');
  for (const [index, source] of producers.entries()) {
    text
      .h4(`Source ${index + 1}`)
      .list(
        [
          labeled('Producer', source.producer),
          labeled('Title', source.title),
          labeled('Citation', source.citation),
          labeled('URL', source.url, (url) => linkOrText('Open the source', url)),
          labeled('License', source.license?.name),
          labeled('License terms', source.license?.url, (url) =>
            linkOrText('Open the license', url),
          ),
          labeled('Published', source.published),
          labeled('Accessed', source.accessed),
          labeled('For columns', source.columns, codeList),
        ].flat(),
      );
  }
}

function renderEntities(text: MarkdownBuilder, entities: Documentation['entities']): void {
  if (!entities) return;
  text.h3(`Entities of the indicators (${entities.length})`).list(
    entities.map(({ code: entityCode, name, ...what }) => {
      const suffix = entityCode === undefined ? '' : ` (${code(entityCode)})`;
      return `${code(name)}${suffix}: ${kindText(what)}`;
    }),
  );
}

/** A text of several paragraphs, quoted so that it can't pass for the server's own words. */
function renderLongText(text: MarkdownBuilder, label: string, value: string | undefined): void {
  if (value === undefined) return;
  const paragraphs = value.split(/\r?\n(?:[^\S\r\n]*\r?\n)+/).map(escapeMarkdownInline);
  text.paragraph(`**${label}:**`).blockquote(paragraphs.join('\n\n'));
}

/**
 * A link when the value is one address and nothing else. Some records have a sentence in its place,
 * or several addresses.
 */
function linkOrText(label: string, value: string): string {
  return /^https?:\/\/\S+$/i.test(value) ? markdownLink(label, value) : escapeMarkdownInline(value);
}
