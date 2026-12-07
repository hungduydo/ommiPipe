/**
 * Compiles `tokens/tokens.json` (W3C Design Tokens, 2025.10 format) into
 * `tokens/tokens.css` (CSS custom properties) and `src/tokens.generated.ts`.
 *
 * Self-contained on purpose: `scripts/build-tokens.ts` runs it with Node's
 * type stripping, so it has no relative imports.
 */

export const TOKEN_TYPES = ['color', 'dimension', 'fontFamily', 'fontWeight', 'duration', 'cubicBezier', 'number'] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];

/** One token after validation: dotted path, type, and its value or alias. */
export type FlatToken = {
  path: string;
  type: TokenType;
  value: unknown;
  /** Dotted path of the token this one points to, for `"{a.b}"` values. */
  alias?: string;
};

export class TokenError extends Error {
  override name = 'TokenError';
}

export const CSS_PREFIX = 'nk';

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const ALIAS = /^\{([a-z0-9-]+(?:\.[a-z0-9-]+)*)\}$/;
const HEX = /^#[0-9a-f]{6}$/i;
const FONT_WEIGHT_KEYWORDS = new Set(['thin', 'hairline', 'extra-light', 'ultra-light', 'light', 'normal', 'regular', 'book', 'medium', 'semi-bold', 'demi-bold', 'bold', 'extra-bold', 'ultra-bold', 'black', 'heavy', 'extra-black', 'ultra-black']);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTokenType = (v: unknown): v is TokenType => typeof v === 'string' && (TOKEN_TYPES as readonly string[]).includes(v);

/** Walks the token tree, inherits group `$type`, and rejects malformed tokens. */
export function flatten(tree: unknown): FlatToken[] {
  if (!isObject(tree)) throw new TokenError('tokens.json must be a JSON object');
  const out: FlatToken[] = [];
  const walk = (node: Record<string, unknown>, path: string[], inherited: TokenType | undefined) => {
    const where = path.join('.') || '(root)';
    let type = inherited;
    if ('$type' in node) {
      if (!isTokenType(node.$type)) {
        throw new TokenError(`${where}: unsupported $type ${JSON.stringify(node.$type)} (allowed: ${TOKEN_TYPES.join(', ')})`);
      }
      type = node.$type;
    }
    if ('$value' in node) {
      if (!type) throw new TokenError(`${where}: no $type on the token or any parent group`);
      const raw = node.$value;
      const ref = typeof raw === 'string' ? ALIAS.exec(raw) : null;
      if (ref?.[1]) out.push({path: where, type, value: raw, alias: ref[1]});
      else out.push({path: where, type, value: checkValue(where, type, raw)});
      return;
    }
    const children = Object.entries(node).filter(([k]) => !k.startsWith('$'));
    if (path.length > 0 && children.length === 0) throw new TokenError(`${where}: missing $value`);
    for (const [key, child] of children) {
      if (!NAME.test(key)) throw new TokenError(`${[...path, key].join('.')}: names use lowercase letters, digits and "-"`);
      if (!isObject(child)) throw new TokenError(`${[...path, key].join('.')}: missing $value (a token is an object with $value)`);
      walk(child, [...path, key], type);
    }
  };
  walk(tree, [], undefined);
  resolveAliases(out);
  return out;
}

function checkValue(where: string, type: TokenType, v: unknown): unknown {
  const bad = (expected: string): never => {
    throw new TokenError(`${where}: $value ${JSON.stringify(v)} is not a valid ${type} (${expected})`);
  };
  switch (type) {
    case 'color': {
      if (typeof v === 'string') return HEX.test(v) ? v.toLowerCase() : bad('"#rrggbb" or an srgb colour object');
      if (!isObject(v) || v.colorSpace !== 'srgb') return bad('colorSpace "srgb"');
      const c = v.components;
      if (!Array.isArray(c) || c.length !== 3 || !c.every((n) => typeof n === 'number' && n >= 0 && n <= 1)) {
        return bad('three components between 0 and 1');
      }
      const alpha = v.alpha ?? 1;
      if (typeof alpha !== 'number' || alpha < 0 || alpha > 1) return bad('alpha between 0 and 1');
      if (v.hex !== undefined && (typeof v.hex !== 'string' || !HEX.test(v.hex))) return bad('hex "#rrggbb"');
      const hex = typeof v.hex === 'string' ? v.hex.toLowerCase() : `#${c.map((n: number) => Math.round(n * 255).toString(16).padStart(2, '0')).join('')}`;
      if (alpha === 1) return hex;
      const [r, g, b] = c.map((n: number) => Math.round(n * 255));
      return `rgb(${r} ${g} ${b} / ${alpha})`;
    }
    case 'dimension':
      if (!isObject(v) || typeof v.value !== 'number' || (v.unit !== 'px' && v.unit !== 'rem')) return bad('{"value": number, "unit": "px" | "rem"}');
      return `${v.value}${v.unit}`;
    case 'duration':
      if (!isObject(v) || typeof v.value !== 'number' || v.value < 0 || (v.unit !== 'ms' && v.unit !== 's')) return bad('{"value": number ≥ 0, "unit": "ms" | "s"}');
      return `${v.value}${v.unit}`;
    case 'fontFamily':
      if (typeof v === 'string' && v) return [v];
      if (Array.isArray(v) && v.length > 0 && v.every((f) => typeof f === 'string' && f)) return v;
      return bad('a name or a non-empty list of names');
    case 'fontWeight':
      if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1000) return v;
      if (typeof v === 'string' && FONT_WEIGHT_KEYWORDS.has(v)) return v;
      return bad('an integer 1–1000 or a weight keyword');
    case 'cubicBezier': {
      const unit = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;
      const ok = Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number') && unit(v[0]) && unit(v[2]);
      return ok ? v : bad('[x1, y1, x2, y2] with x1 and x2 between 0 and 1');
    }
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? v : bad('a number');
  }
}

function resolveAliases(tokens: FlatToken[]) {
  const byPath = new Map(tokens.map((t) => [t.path, t]));
  for (const t of tokens) {
    const seen = [t.path];
    let cur = t;
    while (cur.alias) {
      const next = byPath.get(cur.alias);
      if (!next) throw new TokenError(`${t.path}: alias {${cur.alias}} points to no token`);
      if (seen.includes(next.path)) throw new TokenError(`${t.path}: alias cycle ${[...seen, next.path].join(' → ')}`);
      if (next.type !== t.type) throw new TokenError(`${t.path}: alias {${cur.alias}} is a ${next.type}, not a ${t.type}`);
      seen.push(next.path);
      cur = next;
    }
    if (t.alias) t.value = cur.value;
  }
}

export const cssVar = (path: string) => `--${CSS_PREFIX}-${path.replaceAll('.', '-')}`;

function cssValue(t: FlatToken): string {
  if (t.alias) return `var(${cssVar(t.alias)})`;
  switch (t.type) {
    case 'fontFamily':
      return (t.value as string[]).map((f) => (/^[a-z-]+$/.test(f) ? f : `"${f}"`)).join(', ');
    case 'cubicBezier':
      return `cubic-bezier(${(t.value as number[]).join(', ')})`;
    default:
      return String(t.value);
  }
}

const HEADER = 'Generated from tokens/tokens.json by `pnpm --filter @nuoikenh/ui build:tokens`. Do not edit.';

export function renderCss(tokens: FlatToken[]): string {
  const lines = tokens.map((t) => `  ${cssVar(t.path)}: ${cssValue(t)};`);
  return `/* ${HEADER} */\n:root {\n${lines.join('\n')}\n}\n`;
}

export function renderTs(tokens: FlatToken[]): string {
  const tree: Record<string, unknown> = {};
  for (const t of tokens) {
    const keys = t.path.split('.');
    let node = tree;
    for (const k of keys.slice(0, -1)) node = (node[k] ??= {}) as Record<string, unknown>;
    node[keys[keys.length - 1] as string] = t.value;
  }
  return `// ${HEADER}\n\nexport const tokens = ${JSON.stringify(tree, null, 2)} as const;\n\nexport type Tokens = typeof tokens;\n`;
}

/** tokens.json text → the two generated files. Throws `TokenError` on malformed tokens. */
export function buildTokens(json: string): {css: string; ts: string} {
  let tree: unknown;
  try {
    tree = JSON.parse(json);
  } catch (e) {
    throw new TokenError(`tokens.json is not valid JSON: ${(e as Error).message}`);
  }
  const tokens = flatten(tree);
  return {css: renderCss(tokens), ts: renderTs(tokens)};
}
