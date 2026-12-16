// Interface text is written in English where it is used and passed through t(), which fills its
// `{name}` placeholders.

const fill = (s: string, vars?: Record<string, string | number>) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s);

/** The text with its `{name}` placeholders filled from `vars`. */
export function t(text: string, vars?: Record<string, string | number>): string {
  return fill(text, vars);
}

/** A count with its noun, from the singular and plural forms; `{n}` in them is the number. */
export function plural(n: number, [one, other]: [string, string]): string {
  return fill(n === 1 ? one : other, { n });
}
