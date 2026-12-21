import assert from 'node:assert/strict';
import test from 'node:test';
import { nairobiBusinessDate } from './nairobi_business_date.mjs';

test('Nairobi business day rolls at 21:00 UTC, not at UTC midnight', () => {
  assert.equal(nairobiBusinessDate(0, new Date('2026-12-21T20:59:59Z')), '2026-12-21');
  assert.equal(nairobiBusinessDate(0, new Date('2026-12-21T21:00:00Z')), '2026-12-22');
  assert.equal(nairobiBusinessDate(-1, new Date('2026-12-21T21:30:00Z')), '2026-12-21');
  assert.equal(nairobiBusinessDate(1, new Date('2026-12-21T21:30:00Z')), '2026-12-23');
});

test('Nairobi date arithmetic survives month and year boundaries', () => {
  assert.equal(nairobiBusinessDate(0, new Date('2026-12-31T22:00:00Z')), '2027-01-01');
  assert.equal(nairobiBusinessDate(-1, new Date('2026-12-31T22:00:00Z')), '2026-12-31');
});
