/**
 * Language detection for `source.discover` (design #62 §5, D30; nuoikenh#103). Nothing is ever
 * translated: the result only decides whether a candidate is in the channel's language.
 *
 * The detector is ELD (`eld`, pure JavaScript, Apache-2.0). Its scores are per-language n-gram scores,
 * not probabilities, so the confidence is measured instead: the text is cut into sentence-sized chunks,
 * each chunk is detected on its own, and the confidence of the winning language is the share of the text
 * (by length) whose chunks were reliably detected as that language. A page wholly in one language is 1;
 * a page that is half English and half French is about 0.5; text the detector cannot place lowers it.
 */

export interface LanguageGuess {
  /** ISO 639-1 code, or null when nothing was detected. */
  language: string | null;
  /** 0 to 1. */
  confidence: number;
}

export interface LanguageDetector {
  detect(text: string): LanguageGuess;
}

/** At most this much text is read: a page's language is settled well before its end. */
const MAX_CHARS = 20_000;
const CHUNK_MIN = 120;
const TAIL_MIN = 60;

/** Sentence-sized chunks of at least ~120 characters; a short tail joins the chunk before it. */
export function chunkText(input: string): string[] {
  const sentences = input.slice(0, MAX_CHARS).replace(/\s+/g, ' ').trim().split(/(?<=[.!?。！？])\s+/);
  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    current = current ? `${current} ${sentence}` : sentence;
    if (current.length >= CHUNK_MIN) {
      chunks.push(current);
      current = '';
    }
  }
  if (current.trim()) {
    if (chunks.length > 0 && current.length < TAIL_MIN) chunks[chunks.length - 1] += ` ${current}`;
    else chunks.push(current);
  }
  return chunks;
}

interface ChunkDetector {
  detect(text: string): { language: string; isReliable(): boolean };
}

/** The chunk vote, for any per-chunk detector. */
export function votingDetector(chunkDetector: ChunkDetector): LanguageDetector {
  return {
    detect(text) {
      const weights = new Map<string, number>();
      let total = 0;
      for (const chunk of chunkText(text)) {
        total += chunk.length;
        const result = chunkDetector.detect(chunk);
        if (result.language && result.isReliable()) weights.set(result.language, (weights.get(result.language) ?? 0) + chunk.length);
      }
      let best: string | null = null;
      let bestWeight = 0;
      for (const [language, weight] of weights) {
        if (weight > bestWeight) [best, bestWeight] = [language, weight];
      }
      return { language: best, confidence: total > 0 ? Math.round((bestWeight / total) * 1000) / 1000 : 0 };
    },
  };
}

/** ELD's medium database (about 230 MB in memory), loaded on first use. */
/**
 * The `eld` database the worker loads: the smallest that passes the fixtures (TL on nuoikenh#103). It gives
 * the same answers as `medium` on English, French, half and half, a short text and English with code or
 * quotes, for about 120 MB of memory instead of about 240 MB.
 */
export const ELD_DATABASE = 'extrasmall';

let loaded: Promise<LanguageDetector> | undefined;

/** The `eld` detector, loaded once per process: every caller and every job shares the one database. */
export function eldLanguageDetector(): Promise<LanguageDetector> {
  loaded ??= import('eld/extrasmall').then(({ eld }) => votingDetector(eld));
  return loaded;
}
