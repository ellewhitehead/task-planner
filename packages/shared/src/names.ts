/**
 * Control characters, line and paragraph separators, halves of a character, and
 * codes that reorder the text around them. Joiners and variation selectors stay
 * allowed, because emoji and some scripts need them.
 */
export const forbidden =
  /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/u;
/** Anything but spaces, formatting codes and the blank Braille pattern. */
const visible =
  /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/u;
/** The trimmed name, or undefined if it can't be used. The API schema limits the length. */
export function acceptableName(value: string) {
  const name = value.trim();
  return visible.test(name) && !forbidden.test(name) ? name : undefined;
}

/** Suggestions with the same name are duplicates during bulk import. */
export function suggestionNameKey(name: string) {
  return name.trim().toLowerCase();
}
