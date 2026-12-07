/**
 * @nuoikenh/ui: the one home for the product's look (D37).
 * Design tokens live in tokens/tokens.json; tokens.css and tokens.generated.ts are built from it.
 * Shared Vue 3 components for Directus extensions go in vue/.
 */
export {tokens, type Tokens} from './tokens.generated.js';
export {buildTokens, cssVar, flatten, TokenError, TOKEN_TYPES, type FlatToken, type TokenType} from './build.js';
