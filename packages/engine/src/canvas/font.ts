import {cancelRender, continueRender, delayRender, staticFile} from 'remotion';

/**
 * Be Vietnam Pro, served from public/fonts so a render needs no network (nuoikenh#52). The files are
 * the google/fonts release (SIL OFL 1.1, OFL.txt next to them; asset register, "Fonts used in captions").
 * Only the two weights the scenes use are vendored: 600 and 800.
 */
export const fontFamily = 'Be Vietnam Pro';

const FACES: Array<[weight: string, file: string]> = [
  ['600', 'BeVietnamPro-SemiBold.ttf'],
  ['800', 'BeVietnamPro-ExtraBold.ttf'],
];

if (typeof document !== 'undefined' && typeof FontFace !== 'undefined') {
  const handle = delayRender(`Loading ${fontFamily}`);
  Promise.all(
    FACES.map(async ([weight, file]) => {
      const face = new FontFace(fontFamily, `url(${staticFile(`fonts/be-vietnam-pro/${file}`)}) format('truetype')`, {weight});
      document.fonts.add(await face.load());
    }),
  ).then(
    () => continueRender(handle),
    (error) => cancelRender(error),
  );
}
