/**
 * Web search for `serp_query` registry rows (design #62 §7, nuoikenh#103), behind `SearchProvider` so the
 * provider can change. No provider ships yet: choosing one is the owner's cost decision (PO, nuoikenh#106),
 * so the default is {@link noSearchProvider}, and `serp_query` rows record that no provider is configured.
 */

export interface SearchResult {
  url: string;
  title: string | null;
}

export interface SearchProvider {
  readonly name: string;
  search(query: string, language: 'en'): Promise<SearchResult[]>;
}

/** The provider failed, answered something unreadable, or there is none. Never carries a key. */
export class SearchProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchProviderError';
  }
}

/** The default until a provider is chosen (nuoikenh#106): every search fails, naming why. */
export const noSearchProvider: SearchProvider = {
  name: 'none',
  search: async () => {
    throw new SearchProviderError('search provider not configured');
  },
};
