import { z } from 'zod';

/**
 * The post templates the renderer can draw (design #37 §2: `templates.code_id` and `version`), each version
 * with its data schema, its sizes and the composition in `templates/` that draws it. An approved version
 * never changes: a change is a new version (and a new composition). The `templates` table (#37 B) points
 * at these by `code_id` and `version`; `data_schema` names the schema.
 *
 * The data takes core-content text and numbers only (D18): no URLs and no images. Assets (the logo, other
 * fonts) come with the look system (#37 C) as OWNED or LICENSED asset ids, through the rights gate (#37 D).
 */

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\n\r]*$/, 'must be one line');

/** quote-card v1: a quote from the core content, who said it, an optional context line and the source credit. */
export const quoteCardV1Data = z.strictObject({
  quote: z.string().trim().min(1).max(240),
  attribution: line(60),
  context: line(90).optional(),
  source: line(80),
});
export type QuoteCardV1Data = z.infer<typeof quoteCardV1Data>;

export interface TemplateVersion {
  /** The Remotion composition in templates/Root.tsx. */
  composition: string;
  /** The zod schema of the job's `data`, by the name `templates.data_schema` stores. */
  dataSchemaName: string;
  dataSchema: z.ZodType;
  /** width × height this version is designed for. */
  sizes: ReadonlyArray<readonly [number, number]>;
}

export const TEMPLATES: Readonly<Record<string, Readonly<Record<number, TemplateVersion>>>> = {
  'quote-card': {
    1: { composition: 'quote-card-v1', dataSchemaName: 'quoteCardV1Data', dataSchema: quoteCardV1Data, sizes: [[1080, 1350]] },
  },
};

export function templateVersion(codeId: string, version: number): TemplateVersion | undefined {
  return Object.hasOwn(TEMPLATES, codeId) && Object.hasOwn(TEMPLATES[codeId]!, version) ? TEMPLATES[codeId]![version] : undefined;
}
