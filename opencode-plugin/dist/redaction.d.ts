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
    text: string;
    count: number;
}
/**
 * Apply deny-list regexes and return the redacted string.
 */
export declare function redactSecrets(text: string, denyList: RegExp[]): string;
/**
 * Apply deny-list regexes and return both the redacted string and the
 * total number of replacements made.
 *
 * Each regex is applied against the original input so that patterns do
 * not interfere with each other.  The final text is built by taking the
 * union of all match spans and replacing them in a single pass.
 */
export declare function redactSecretsWithCount(text: string, denyList: RegExp[]): RedactionResult;
//# sourceMappingURL=redaction.d.ts.map