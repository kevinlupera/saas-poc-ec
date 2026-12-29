import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidScheduleError, validateWeek, weekdaysOutside } from './schedule.ts'

const b = (weekday: number, start: string, end: string) => ({ weekday, start, end })

test('a split shift is kept, sorted; touching blocks are joined; no blocks is a closed week', () => {
  assert.deepEqual(validateWeek({ blocks: [b(1, '15:00', '19:00'), b(0, '10:00', '24:00'), b(1, '09:00', '13:00')] }), [b(0, '10:00', '24:00'), b(1, '09:00', '13:00'), b(1, '15:00', '19:00')])
  assert.deepEqual(validateWeek({ blocks: [b(1, '13:00', '19:00'), b(1, '09:00', '13:00'), b(2, '13:00', '14:00')] }), [b(1, '09:00', '19:00'), b(2, '13:00', '14:00')])
  assert.deepEqual(validateWeek({ blocks: [] }), [])
})

test('anything else is refused, naming the block', () => {
  const refused = (blocks: unknown, message: RegExp) => assert.throws(() => validateWeek({ blocks }), (e) => e instanceof InvalidScheduleError && message.test(e.message), JSON.stringify(blocks)?.slice(0, 80))
  refused(undefined, /^blocks must be a list/)
  refused([null], /^blocks\[0\]\.weekday/)
  for (const weekday of [-1, 7, 1.5, '1']) refused([{ ...b(1, '09:00', '10:00'), weekday }], /^blocks\[0\]\.weekday/)
  for (const start of ['9:00', '24:00', '09:60', '09:00:00', 9]) refused([{ ...b(1, '', '24:00'), start }], /^blocks\[0\]\.start/)
  for (const end of ['24:01', '25:00', '', null]) refused([b(1, '09:00', '10:00'), { ...b(1, '11:00', ''), end }], /^blocks\[1\]\.end/)
  refused([b(1, '10:00', '10:00')], /start before it ends/)
  refused([b(1, '22:00', '02:00')], /past midnight/)
  refused([b(1, '12:00', '15:00'), b(1, '09:00', '13:00')], /overlap on weekday 1: 09:00-13:00 and 12:00-15:00/)
  const hourly = (n: number) => Array.from({ length: n }, (_, i) => b(3, `${String(i + 1).padStart(2, '0')}:00`, `${String(i + 1).padStart(2, '0')}:30`))
  assert.equal(validateWeek({ blocks: hourly(10) }).length, 10)
  refused(hourly(11), /at most 10 per day/)
  refused(Array.from({ length: 71 }, () => null), /at most 10 per day/)
})

test('outside: every block must fit in one opening block of its day', () => {
  const opening = [b(1, '09:00', '13:00'), b(1, '15:00', '19:00'), b(2, '09:00', '24:00')]
  assert.deepEqual(weekdaysOutside([b(1, '09:00', '13:00'), b(1, '16:00', '18:00'), b(2, '20:00', '24:00')], opening), [])
  assert.deepEqual(weekdaysOutside([b(3, '09:00', '10:00'), b(1, '12:00', '16:00'), b(1, '08:59', '10:00'), b(2, '09:00', '10:00')], opening), [1, 3])
  // Opening hours stored as touching blocks are one stretch.
  assert.deepEqual(weekdaysOutside([b(1, '09:00', '19:00')], [b(1, '13:00', '19:00'), b(1, '09:00', '13:00')]), [])
  assert.deepEqual(weekdaysOutside([], []), [])
})
