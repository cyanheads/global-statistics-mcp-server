/**
 * @fileoverview Zod pieces shared by the upstream's JSON bodies. Its fields are often missing, null
 * or blank, and all three mean the same: not given.
 * @module services/owid/upstream-schema
 */

import { z } from '@cyanheads/mcp-ts-core';

/** A link to a glossary popup of the upstream's site, which leads nowhere outside it. */
const GLOSSARY_LINK = /\[([^\]]+)\]\(#dod:[^)]*\)/g;

/** Text, trimmed, or `undefined` when there is none. */
export const optionalText = z
  .string()
  .nullish()
  .transform((text) => text?.trim().replace(GLOSSARY_LINK, '$1') || undefined);

/** A number, or `undefined` when there is none. */
export const optionalNumber = z
  .number()
  .nullish()
  .transform((value) => value ?? undefined);

/** Markdown text. Some records split it into a list, which is put back together as bullets. */
export const optionalMarkdown = z.union([
  optionalText,
  z
    .array(z.string())
    .transform(
      (items) =>
        items.map((item) => `- ${item.replace(GLOSSARY_LINK, '$1')}`).join('\n') || undefined,
    ),
]);

/** Notes on where a series stops being comparable. */
export const annotationRecords = z
  .array(
    z.object({
      entities: z
        .array(z.string())
        .nullish()
        .transform((names) => names ?? undefined),
      text: z.string().transform((text) => text.replace(GLOSSARY_LINK, '$1')),
      time: z
        .union([z.number(), z.string()])
        .nullish()
        .transform((time) => time ?? undefined),
      timeEnd: z
        .union([z.number(), z.string()])
        .nullish()
        .transform((time) => time ?? undefined),
    }),
  )
  .nullish()
  .transform((records) => records ?? []);
