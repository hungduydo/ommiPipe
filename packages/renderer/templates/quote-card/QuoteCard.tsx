import React from 'react';
import {AbsoluteFill} from 'remotion';
// Be Vietnam Pro from the engine's vendored fonts (SIL OFL 1.1); the import loads the faces before the frame.
import {fontFamily} from '@nuoikenh/engine/src/canvas/font';
import type {TemplateProps} from '../types';

/** quote-card v1 data (src/templates.ts validates it): core-content text only, no images (D18). */
export type QuoteCardData = {
  quote: string;
  attribution: string;
  context?: string;
  source: string;
};

export const QUOTE_CARD_SAMPLE: TemplateProps<QuoteCardData> = {
  data: {
    quote: 'Day 25: we loaded the limestone blocks at Tura and sailed north to Giza with the morning wind.',
    attribution: 'Merer, inspector of a boat crew',
    context: 'The oldest known papyrus diary, about 2560 BC',
    source: 'Wadi al-Jarf papyri (Papyrus Jarf A and B)',
  },
  look: {version: 1, colors: {background: '#1f2a44', text: '#f7f1e3', accent: '#e0a43a'}},
};

/** The quote shrinks in steps as it gets longer, so a 240-character quote still fits; fixed steps keep renders stable. */
export function quoteSize(length: number): number {
  if (length <= 80) return 76;
  if (length <= 140) return 64;
  if (length <= 190) return 56;
  return 50;
}

/** The quote card (design #37 C): a quote from the core content, who said it, and the source credit. */
export const QuoteCard: React.FC<TemplateProps<QuoteCardData>> = ({data, look}) => {
  const {background, text, accent} = look.colors;
  return (
    <AbsoluteFill style={{backgroundColor: background, color: text, fontFamily, padding: '120px 96px 96px'}}>
      <div style={{width: 120, height: 12, backgroundColor: accent, borderRadius: 6}} />
      <div style={{fontSize: 220, fontWeight: 800, lineHeight: 0.8, color: accent, marginTop: 56, height: 140}}>“</div>
      <div style={{fontSize: quoteSize(data.quote.length), fontWeight: 800, lineHeight: 1.22, marginTop: 8, flexGrow: 1}}>
        {data.quote}
      </div>
      <div style={{fontSize: 40, fontWeight: 800, color: accent}}>— {data.attribution}</div>
      {data.context ? <div style={{fontSize: 32, fontWeight: 600, marginTop: 14, opacity: 0.85}}>{data.context}</div> : null}
      <div style={{fontSize: 26, fontWeight: 600, marginTop: 56, opacity: 0.7, borderTop: `2px solid ${accent}`, paddingTop: 24}}>
        Source: {data.source}
      </div>
    </AbsoluteFill>
  );
};
