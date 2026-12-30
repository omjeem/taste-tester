/** Reads the DNS messages that show up in a trace. Input holds one byte per character. */

export type DnsMessage = { host: string; response: boolean; addresses: string[] };

export function readDns(bytes: string): DnsMessage | null {
  if (bytes.length < 17) return null;
  const byte = (at: number) => bytes.charCodeAt(at);
  const word = (at: number) => (byte(at) << 8) | byte(at + 1);
  if (word(4) !== 1) return null; // every real message asks exactly one question

  const question = readName(bytes, 12);
  if (!question?.name) return null;
  const response = (byte(2) & 0x80) !== 0;
  const addresses: string[] = [];

  if (response) {
    let at = question.end + 4;
    for (let i = 0; i < word(6) && at + 10 < bytes.length; i++) {
      const owner = readName(bytes, at);
      if (!owner) break;
      const type = word(owner.end);
      const length = word(owner.end + 8);
      const data = owner.end + 10;
      if (type === 1 && length === 4 && data + 4 <= bytes.length) {
        addresses.push([0, 1, 2, 3].map((n) => byte(data + n)).join('.'));
      } else if (type === 28 && length === 16 && data + 16 <= bytes.length) {
        addresses.push(Array.from({ length: 8 }, (_, n) => word(data + n * 2).toString(16)).join(':'));
      }
      at = data + length;
    }
  }
  return { host: question.name.toLowerCase(), response, addresses };
}

function readName(bytes: string, start: number): { name: string; end: number } | null {
  const parts: string[] = [];
  let at = start;
  let end = -1;
  for (let jumps = 0; jumps < 20; ) {
    if (at >= bytes.length) return null;
    const length = bytes.charCodeAt(at);
    if (length === 0) return { name: parts.join('.'), end: end === -1 ? at + 1 : end };
    if (length >= 192) {
      // A pointer to a name that appeared earlier in the message.
      if (end === -1) end = at + 2;
      at = ((length & 63) << 8) | bytes.charCodeAt(at + 1);
      jumps++;
      continue;
    }
    if (length > 63 || at + 1 + length > bytes.length) return null;
    // Unprintable bytes in a name are shown as escapes, so nothing odd reaches a page or a terminal.
    parts.push(
      bytes
        .slice(at + 1, at + 1 + length)
        .replace(/[^\x21-\x7e]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`),
    );
    at += length + 1;
  }
  return null;
}
