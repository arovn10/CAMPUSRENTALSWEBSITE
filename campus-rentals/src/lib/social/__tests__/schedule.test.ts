/**
 * Slot generation under the default and a custom publishing schedule.
 * Run: npm run test:social
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { upcomingSlots, rolesForDays, parseSchedule, zonedTimeToUtc, describeSchedule, DEFAULT_SCHEDULE } from '../campaign'

const NOW = new Date('2026-12-07T15:00:00Z') // Mon Dec 7, 2026, 9:00 AM CST

test('no saved schedule = Mon/Wed/Fri 8:00 AM CT (14:00 UTC in winter), roles unit/feature/lineup', () => {
  // Mon the 7th at 14:00 UTC is inside the 12h review lead, so Wednesday is first.
  assert.deepEqual(
    upcomingSlots(NOW, 6).map((s) => [s.at.toISOString(), s.role]),
    [
      ['2026-12-09T14:00:00.000Z', 'feature'],
      ['2026-12-11T14:00:00.000Z', 'lineup'],
      ['2026-12-14T14:00:00.000Z', 'unit'],
      ['2026-12-16T14:00:00.000Z', 'feature'],
      ['2026-12-18T14:00:00.000Z', 'lineup'],
      ['2026-12-21T14:00:00.000Z', 'unit'],
    ],
  )
  // Passing null is the same as passing nothing.
  assert.deepEqual(upcomingSlots(NOW, 6, null), upcomingSlots(NOW, 6))
})

test('custom schedule: Tue/Thu at 18:30 CT in winter (CST, UTC−6)', () => {
  const s = parseSchedule({ days: [4, 2], time: '18:30', timezone: 'America/Chicago' })
  assert.ok(s)
  const slots = upcomingSlots(NOW, 4, s)
  assert.deepEqual(
    slots.map((x) => [x.at.toISOString(), x.role, x.day]),
    [
      ['2026-12-09T00:30:00.000Z', 'unit', '2026-12-08'], // Tue 6:30 PM CST
      ['2026-12-11T00:30:00.000Z', 'feature', '2026-12-10'], // Thu
      ['2026-12-16T00:30:00.000Z', 'unit', '2026-12-15'],
      ['2026-12-18T00:30:00.000Z', 'feature', '2026-12-17'],
    ],
  )
})

test('custom schedule keeps wall-clock time across DST (8:00 CDT = 13:00 UTC)', () => {
  const s = parseSchedule({ days: [1, 3, 5], time: '08:00' })!
  const slots = upcomingSlots(new Date('2027-04-01T12:00:00Z'), 3, s) // Thu Apr 1, 2027 (CDT)
  assert.deepEqual(
    slots.map((x) => [x.at.toISOString(), x.role]),
    [
      ['2027-04-02T13:00:00.000Z', 'lineup'], // Fri
      ['2027-04-05T13:00:00.000Z', 'unit'], // Mon
      ['2027-04-07T13:00:00.000Z', 'feature'], // Wed
    ],
  )
  assert.equal(zonedTimeToUtc(2027, 1, 4, 8, 0, 'America/Chicago').toISOString(), '2027-01-04T14:00:00.000Z')
})

test('roles follow chosen days in week order (Mon first, Sun last) and cycle', () => {
  assert.deepEqual(rolesForDays([5, 1, 3]), { 1: 'unit', 3: 'feature', 5: 'lineup' })
  assert.deepEqual(rolesForDays([0, 1, 2, 4, 5]), { 1: 'unit', 2: 'feature', 4: 'lineup', 5: 'unit', 0: 'feature' })
  const fourDays = upcomingSlots(NOW, 4, parseSchedule({ days: [1, 2, 4, 5], time: '09:00' })!)
  assert.deepEqual(
    fourDays.map((x) => [x.day, x.role]),
    [
      ['2026-12-08', 'feature'], // Tue
      ['2026-12-10', 'lineup'], // Thu
      ['2026-12-11', 'unit'], // Fri — the cycle wraps
      ['2026-12-14', 'unit'], // Mon
    ],
  )
})

test('parseSchedule rejects bad input', () => {
  assert.equal(parseSchedule({ days: [], time: '08:00' }), null)
  assert.equal(parseSchedule({ days: [7], time: '08:00' }), null)
  assert.equal(parseSchedule({ days: [1], time: '8:00' }), null)
  assert.equal(parseSchedule({ days: [1], time: '24:00' }), null)
  assert.equal(parseSchedule({ days: [1], time: '08:00', timezone: 'UTC' }), null)
  assert.equal(parseSchedule('Mon'), null)
  assert.deepEqual(parseSchedule({ days: [5, 1, 1], time: '07:15' }), { days: [1, 5], time: '07:15', timezone: 'America/Chicago' })
  assert.equal(describeSchedule(DEFAULT_SCHEDULE), 'Mon/Wed/Fri at 8:00 AM CT')
})

test('no saved schedule stays 8:00 AM CT in daylight time (13:00 UTC), not 9:00', () => {
  const july = new Date('2027-07-04T12:00:00Z') // a Sunday
  const [first] = upcomingSlots(july, 1, null)
  assert.equal(first.at.toISOString(), '2027-07-05T13:00:00.000Z')
  assert.equal(first.role, 'unit')
})

test('no slots on Dec 24-25 or Dec 31-Jan 1 (Central time)', async () => {
  const { isHolidaySlot } = await import('../campaign')
  const everyDay = { days: [0, 1, 2, 3, 4, 5, 6], time: '08:00', timezone: 'America/Chicago' }
  const slots = upcomingSlots(new Date('2026-12-20T12:00:00Z'), 20, everyDay)
  const days = slots.map((s) => s.day)
  for (const d of ['2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01']) assert.ok(!days.includes(d), d)
  assert.ok(days.includes('2026-12-26') && days.includes('2027-01-02'))
  // Dec 25 slot from the default schedule (Fri) is skipped too.
  assert.ok(!upcomingSlots(new Date('2026-12-21T12:00:00Z'), 6, null).some((s) => s.day === '2026-12-25'))
  // 8 PM CT on Dec 31 is still Dec 31 in Central time though Jan 1 in UTC.
  assert.ok(isHolidaySlot(new Date('2027-01-01T02:00:00Z')))
  assert.ok(!isHolidaySlot(new Date('2027-01-02T14:00:00Z')))
})
