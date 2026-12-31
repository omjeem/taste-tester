/**
 * Authors write the description for npm's own page, and some put badges or other Markdown there. This keeps the words.
 * Null when none are left.
 */
export function plainDescription(text: string | null): string | null {
  const plain = (text ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // Images, such as badges.
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // Links keep their words.
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/^[\s#>|*-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /\p{L}{2}/u.test(plain) ? plain : null;
}
