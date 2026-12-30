import { BlockList, isIPv4, isIPv6 } from 'node:net';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const FLOOD = {
  /** Requests in one minute. Opening a page takes about ten. */
  perMinute: 300,
  /** An address that goes on up to this number, although it was told to slow down, is not a person. */
  blockFrom: 900,
  blockFor: HOUR,
  /** For an address that was already blocked within the last day. */
  blockAgainFor: 24 * HOUR,
  /** Live views that one address can have open at the same time. */
  liveViews: 10,
  /** So a flood from very many addresses cannot fill the memory. */
  mostAddresses: 20_000,
};

export type Refusal = { blocked: boolean; until: number };
type Count = { since: number; requests: number; liveViews: number };
type Block = { at: number; until: number };

/**
 * Keeps one address from taking the site away from everyone else. It only lives in memory: no address is ever
 * written down. A flood from thousands of addresses at once has to be stopped by the network in front of us.
 */
export class Guard {
  readonly #counts = new Map<string, Count>();
  /** Kept apart from the counts, so that a flood from other addresses cannot push a block out. */
  readonly #blocks = new Map<string, Block>();
  readonly #onBlock: (minutes: number) => void;
  #tidiedAt = 0;

  constructor(onBlock: (minutes: number) => void = () => {}) {
    this.#onBlock = onBlock;
  }

  /** Counts a request. Null when it may pass. `cost` is higher for requests that make us do real work. */
  refuse(address: string, cost = 1, now = Date.now()): Refusal | null {
    const block = this.#blocks.get(address);
    if (block && block.until > now) return { blocked: true, until: block.until };
    const count = this.#count(address, now);
    if (now - count.since >= MINUTE) {
      count.since = now;
      count.requests = 0;
    }
    count.requests += cost;
    if (count.requests <= FLOOD.perMinute) return null;
    if (count.requests < FLOOD.blockFrom) return { blocked: false, until: count.since + MINUTE };

    const again = block !== undefined && now - block.at < FLOOD.blockAgainFor;
    const time = again ? FLOOD.blockAgainFor : FLOOD.blockFor;
    this.#blocks.delete(address); // So that the newest block is always the last one in the list.
    this.#blocks.set(address, { at: now, until: now + time });
    dropFirst(this.#blocks);
    this.#onBlock(time / MINUTE);
    return { blocked: true, until: now + time };
  }

  /** Counts a live view until the returned function is called. Null when the address has too many open. */
  openLiveView(address: string, now = Date.now()): (() => void) | null {
    const count = this.#count(address, now);
    if (count.liveViews >= FLOOD.liveViews) return null;
    count.liveViews++;
    return () => void count.liveViews--;
  }

  get size(): number {
    return this.#counts.size + this.#blocks.size;
  }

  #count(address: string, now: number): Count {
    const known = this.#counts.get(address);
    if (known) return known;
    // Looking through all of them takes time, so not more than once in a second.
    if (this.#counts.size >= FLOOD.mostAddresses && now - this.#tidiedAt >= 1000) {
      this.#tidiedAt = now;
      for (const [other, count] of this.#counts)
        if (now - count.since >= MINUTE && count.liveViews === 0) this.#counts.delete(other);
    }
    const count = { since: now, requests: 0, liveViews: 0 };
    this.#counts.set(address, count);
    dropFirst(this.#counts);
    return count;
  }
}

function dropFirst(list: Map<string, unknown>): void {
  const first = list.keys().next().value;
  if (list.size > FLOOD.mostAddresses && first !== undefined) list.delete(first);
}

const PRIVATE = new BlockList();
for (const [start, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
] as const)
  PRIVATE.addSubnet(start, bits, 'ipv4');
for (const [start, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
] as const)
  PRIVATE.addSubnet(start, bits, 'ipv6');

/**
 * What counts as one address. A home or a server usually owns a whole /64 block of IPv6 addresses, so that is
 * one. Null for a private address: then a proxy hides who it is, and blocking it would block everybody.
 */
export function networkOf(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  const ip = address.trim().replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIPv4(ip)) return PRIVATE.check(ip, 'ipv4') ? null : ip;
  if (!isIPv6(ip) || PRIVATE.check(ip, 'ipv6')) return null;
  const [start = '', end] = ip.split('::');
  const before = start.split(':').filter(Boolean);
  const after = (end ?? '').split(':').filter(Boolean);
  const zeros = end === undefined ? 0 : Math.max(0, 8 - before.length - after.length);
  const groups = [...before, ...Array<string>(zeros).fill('0'), ...after].slice(0, 4);
  return `${groups.map((group) => Number.parseInt(group, 16).toString(16)).join(':')}::/64`;
}
