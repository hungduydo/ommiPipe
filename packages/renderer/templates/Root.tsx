import React from 'react';
import {Still} from 'remotion';
import {QuoteCard, QUOTE_CARD_SAMPLE} from './quote-card/QuoteCard';

/**
 * One composition per template version, named `<code_id>-v<version>` (src/templates.ts maps the job's
 * template id and version to it). A new version is a new composition, so an approved version never changes.
 */
export const TemplatesRoot: React.FC = () => (
  <>
    <Still id="quote-card-v1" component={QuoteCard} defaultProps={QUOTE_CARD_SAMPLE} width={1080} height={1350} />
  </>
);
