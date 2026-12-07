import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {buildTokens, cssVar, flatten, TokenError} from '../src/build.js';
import {tokens} from '../src/index.js';

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const build = (tree: unknown) => buildTokens(JSON.stringify(tree));

describe('generated files', () => {
  it('match tokens/tokens.json (run `pnpm --filter @nuoikenh/ui build:tokens` after editing it)', () => {
    const out = buildTokens(read('tokens/tokens.json'));
    expect(read('tokens/tokens.css')).toBe(out.css);
    expect(read('src/tokens.generated.ts')).toBe(out.ts);
  });

  it('export resolved values, with aliases followed', () => {
    expect(tokens.color.brand.default).toMatch(/^#[0-9a-f]{6}$/);
    expect(tokens.color.focus).toBe(tokens.color.brand.default);
    expect(tokens.space['4']).toBe('16px');
  });
});

describe('malformed tokens fail the build', () => {
  it('a token without $value', () => {
    expect(() => build({color: {$type: 'color', brand: {$description: 'no value'}}})).toThrow(/color\.brand: missing \$value/);
  });

  it('an unknown $type', () => {
    expect(() => build({space: {$type: 'spacing', s: {$value: {value: 4, unit: 'px'}}}})).toThrow(/space: unsupported \$type "spacing"/);
  });

  it('a value that does not match its $type', () => {
    expect(() => build({color: {$type: 'color', brand: {$value: 'blue'}}})).toThrow(TokenError);
    expect(() => build({space: {$type: 'dimension', s: {$value: '4px'}}})).toThrow(/not a valid dimension/);
  });

  it('a token with no $type anywhere', () => {
    expect(() => build({misc: {x: {$value: 1}}})).toThrow(/no \$type/);
  });

  it('an alias to nothing, a cycle, or another type', () => {
    expect(() => build({color: {$type: 'color', a: {$value: '{color.b}'}}})).toThrow(/points to no token/);
    expect(() => build({color: {$type: 'color', a: {$value: '{color.b}'}, b: {$value: '{color.a}'}}})).toThrow(/alias cycle/);
    expect(() => build({n: {$type: 'number', one: {$value: 1}}, color: {$type: 'color', a: {$value: '{n.one}'}}})).toThrow(/is a number, not a color/);
  });

  it('invalid JSON', () => {
    expect(() => buildTokens('{')).toThrow(/not valid JSON/);
  });
});

describe('output', () => {
  it('keeps aliases as CSS variables so an override cascades', () => {
    const {css} = build({color: {$type: 'color', brand: {$value: '#1F4E8C'}, focus: {$value: '{color.brand}'}}});
    expect(css).toContain('--nk-color-brand: #1f4e8c;');
    expect(css).toContain('--nk-color-focus: var(--nk-color-brand);');
  });

  it('formats families, curves, durations and srgb colours', () => {
    const flat = flatten({
      f: {$type: 'fontFamily', sans: {$value: ['Be Vietnam Pro', 'sans-serif']}},
      e: {$type: 'cubicBezier', std: {$value: [0.2, 0, 0, 1]}},
      d: {$type: 'duration', q: {$value: {value: 120, unit: 'ms'}}},
      c: {$type: 'color', a: {$value: {colorSpace: 'srgb', components: [1, 0, 0], alpha: 0.5}}},
    });
    const {css} = build({
      f: {$type: 'fontFamily', sans: {$value: ['Be Vietnam Pro', 'sans-serif']}},
      e: {$type: 'cubicBezier', std: {$value: [0.2, 0, 0, 1]}},
    });
    expect(css).toContain('--nk-f-sans: "Be Vietnam Pro", sans-serif;');
    expect(css).toContain('--nk-e-std: cubic-bezier(0.2, 0, 0, 1);');
    expect(flat.find((t) => t.path === 'd.q')?.value).toBe('120ms');
    expect(flat.find((t) => t.path === 'c.a')?.value).toBe('rgb(255 0 0 / 0.5)');
    expect(cssVar('font.size.md')).toBe('--nk-font-size-md');
  });
});
