const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "3 hours ago", for a time in the past. */
export function ago(then: number, now = Date.now()): string {
  const passed = now - then;
  if (passed < MINUTE) return 'just now';
  const [size, unit] = passed < HOUR ? [MINUTE, 'minute'] : passed < DAY ? [HOUR, 'hour'] : [DAY, 'day'];
  const count = Math.floor(passed / size);
  if (unit === 'day' && count > 30) return `on ${date(then)}`;
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** "in 4 minutes", for a time to come. */
export function until(then: number, now = Date.now()): string {
  const left = then - now;
  if (left < MINUTE) return 'in less than a minute';
  const [size, unit] = left < HOUR ? [MINUTE, 'minute'] : [HOUR, 'hour'];
  const count = Math.ceil(left / size);
  return `in ${count} ${unit}${count === 1 ? '' : 's'}`;
}

export const date = (time: number): string =>
  new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
export const dateTime = (time: number): string =>
  new Date(time).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export function seconds(ms: number): string {
  if (ms < 1000) return 'under 1 s';
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}
