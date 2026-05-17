/**
 * Secret redaction for capture-side text.
 *
 * Applies a deny-list of regex patterns to input text, replacing every
 * matching span with `[REDACTED]`.  Patterns are applied sequentially in
 * array order; each regex is tested against the *original* input so that
 * overlapping patterns from different entries are handled independently.
 *
 * This module is capture-side only -- it does NOT touch recall injection.
 * The deny-list regexes are supplied by plugin-config (T15).
 */

export interface RedactionResult {
  text: string
  count: number
}

/**
 * Apply deny-list regexes and return the redacted string.
 */
export function redactSecrets(text: string, denyList: RegExp[]): string {
  return redactSecretsWithCount(text, denyList).text
}

/**
 * Apply deny-list regexes and return both the redacted string and the
 * total number of replacements made.
 *
 * Each regex is applied against the original input so that patterns do
 * not interfere with each other.  The final text is built by taking the
 * union of all match spans and replacing them in a single pass.
 */
export function redactSecretsWithCount(
  text: string,
  denyList: RegExp[],
): RedactionResult {
  if (denyList.length === 0) return { text, count: 0 }

  const spans: Array<[number, number]> = []

  for (const re of denyList) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      spans.push([m.index, m.index + m[0].length])
      if (m[0].length === 0) {
        re.lastIndex = m.index + 1
      }
    }
  }

  if (spans.length === 0) return { text, count: 0 }

  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])

  const merged: Array<[number, number]> = []
  for (const span of spans) {
    if (merged.length === 0) {
      merged.push(span)
      continue
    }
    const last = merged[merged.length - 1]
    if (span[0] <= last[1]) {
      last[1] = Math.max(last[1], span[1])
    } else {
      merged.push(span)
    }
  }

  const parts: string[] = []
  let cursor = 0
  for (const [start, end] of merged) {
    if (start > cursor) {
      parts.push(text.slice(cursor, start))
    }
    parts.push("[REDACTED]")
    cursor = end
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor))
  }

  return { text: parts.join(""), count: merged.length }
}