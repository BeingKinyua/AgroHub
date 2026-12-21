/** Calendar dates for Nairobi-ledger test fixtures.
 * PostgreSQL invoice posting uses Africa/Nairobi, so tests must not use the
 * runner's UTC calendar date, especially between 21:00 and 23:59 UTC.
 */
export function nairobiBusinessDate(days = 0, instant = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Nairobi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(instant).map(({ type, value }) => [type, value]),
  );
  const midnightUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
  );
  return new Date(midnightUtc + days * 86400000).toISOString().slice(0, 10);
}
