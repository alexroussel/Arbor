/** Rough check of `git check-ref-format` rules for a branch or tag name typed by the user. */
export function isValidRefName(name: string): boolean {
  return name.length > 0 && !/(^[-/.])|(\.\.)|([\s~^:?*[\\])|(\/$)|(\.lock$)|(@\{)/.test(name);
}
