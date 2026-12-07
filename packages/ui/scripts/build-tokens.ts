// Generates tokens/tokens.css and src/tokens.generated.ts from tokens/tokens.json.
//   node scripts/build-tokens.ts           write the files
//   node scripts/build-tokens.ts --check   exit 1 if the committed files are out of date
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildTokens} from '../src/build.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = {css: `${root}tokens/tokens.css`, ts: `${root}src/tokens.generated.ts`};

const out = buildTokens(readFileSync(`${root}tokens/tokens.json`, 'utf8'));

if (process.argv.includes('--check')) {
  const stale = (Object.keys(files) as Array<keyof typeof files>).filter((k) => {
    try {
      return readFileSync(files[k], 'utf8') !== out[k];
    } catch {
      return true;
    }
  });
  if (stale.length) {
    console.error(`Out of date: ${stale.map((k) => files[k]).join(', ')}. Run: pnpm --filter @nuoikenh/ui build:tokens`);
    process.exit(1);
  }
} else {
  for (const k of Object.keys(files) as Array<keyof typeof files>) writeFileSync(files[k], out[k]);
}
