/** The look a template draws in (design #37 §2, one per niche). Fonts and the logo join with the look system (#37 C). */
export type Look = {
  version: number;
  colors: {background: string; text: string; accent: string};
};

/** Props of every template composition: the template's data and the look (a type, as Remotion's props must be). */
export type TemplateProps<D> = {
  data: D;
  look: Look;
};
