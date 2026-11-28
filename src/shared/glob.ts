/**
 * File-name search patterns.
 *
 *  - `*` matches any run of characters, `?` exactly one; everything else is
 *    literal (so `c++`, `(1)`, `a.b` are safe and mean what they say).
 *  - A pattern WITH a wildcard must match the whole name: `*.txt` does not
 *    match `a.txt.bak`.
 *  - A pattern WITHOUT a wildcard matches anywhere in the name (`report`
 *    finds `q3-report.pdf`), as the search box always behaved.
 *  - `*.*` matches every name, with or without a dot (commander convention).
 *  - Several patterns may be separated by `;` or `,` — any one may match.
 *
 * Matching is case-insensitive.
 */
const REGEX_META = /[.+^${}()|[\]\\]/g

function onePattern(glob: string): string {
  if (glob === '*.*') return '^.*$'
  const hasWildcard = /[*?]/.test(glob)
  const body = glob
    .replace(REGEX_META, '\\$&')
    .replace(/\*+/g, '.*')
    .replace(/\?/g, '.')
  return hasWildcard ? `^${body}$` : body
}

export function globToRegExp(pattern: string): RegExp {
  const parts = pattern
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) return /^.*$/i
  return new RegExp(parts.map((p) => `(?:${onePattern(p)})`).join('|'), 'i')
}

/**
 * Content search accepts a regular expression; text that is not a valid one
 * (an unbalanced `(`, `c++`) is searched for literally instead of throwing.
 */
export function contentPatternToRegExp(pattern: string): RegExp {
  try {
    return new RegExp(pattern, 'i')
  } catch {
    return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  }
}
