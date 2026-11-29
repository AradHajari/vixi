// S3 (owner notes p5-6): inline code in the Expo app's markdown (components/Markdown.tsx).

/**
 * Short inline code stays on one line: a word joiner (U+2060) after each character the line breaker may break after
 * ("/", "-", ".", ...), so iOS never leaves a lone "/" in a highlighted box at a line end with "private/tmp/r2n-ws" on the
 * next line. A long span (more than about a line) keeps its natural break points. Only what is drawn changes: Copy and
 * Share use the message text.
 */
export function keepCodeTogether(code: string): string {
  return code.length > 32 ? code : code.replace(/([/\\\-.,;:?!%&=+|)\]}])(?=\S)/g, "$1\u2060");
}
