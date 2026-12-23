// Names that tell two entries of a list apart.
import { t } from "../../i18n.ts";

/** The first of name(1), name(2), … that no entry has. */
function free(taken: readonly { title: string }[], name: (n: number) => string): string {
  const have = new Set(taken.map((x) => x.title));
  let n = 1;
  while (have.has(name(n))) n++;
  return name(n);
}

/** "Name", "Name (2)", … */
export const numbered = (title: string, taken: readonly { title: string }[]): string => free(taken, (n) => (n > 1 ? `${title} (${n})` : title));

/** "Name (copy)", "Name (copy 2)", … */
export const copyTitle = (title: string, taken: readonly { title: string }[]): string =>
  free(taken, (n) => (n > 1 ? t("{title} (copy {n})", { title, n }) : t("{title} (copy)", { title })));
