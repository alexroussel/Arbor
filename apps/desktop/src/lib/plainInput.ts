/**
 * Attributes for search and filter fields: no spelling correction, capitalization or
 * completion. On macOS they also turn off the inline prediction bubble, which covers the
 * first result under the field and swallows clicks on it.
 */
export const plainInput = {
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "off",
  spellCheck: false,
} as const;
