/**
 * Every fake secret on a test Sprite contains the same random marker. These are the ways it can look after a
 * package has encoded it.
 */
export function baitForms(marker: string): string[] {
  const hex = Buffer.from(marker).toString('hex');
  // Base64 depends on how many bytes come before the marker, so there are three possibilities.
  const base64 = [0, 1, 2].map((before) =>
    Buffer.from('\0'.repeat(before) + marker)
      .toString('base64')
      .slice(before === 0 ? 0 : before + 1, -4),
  );
  return [marker, hex, ...base64, marker.split('').reverse().join('')].map((form) => form.toLowerCase());
}

export function holdsBait(text: string, forms: string[]): boolean {
  const lower = text.toLowerCase();
  // A name may be cut into pieces of 63 letters, so look at it without the dots as well.
  const joined = lower.replaceAll('.', '');
  return forms.some((form) => lower.includes(form) || joined.includes(form));
}
