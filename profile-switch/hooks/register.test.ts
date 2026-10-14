import { expect, test } from 'claude-code/testing'

import { hex, kindOf, parseArgs, parseUsage, untilReset, usageLines } from './register'

const now = Date.parse('2026-10-15T00:00:00Z')

test('a Max account reads as rolling windows', () => {
  const usage = parseUsage({
    five_hour: { utilization: 23.4, resets_at: '2026-10-15T02:30:00Z' },
    seven_day: { utilization: 60, resets_at: '2026-10-18T00:00:00Z' },
    seven_day_opus: null,
    extra_usage: { is_enabled: false },
  })

  expect(usageLines(usage, now)).toEqual([
    '5-hour: 77% left (23% used) · resets in 2h 30m',
    '7-day: 40% left (60% used) · resets in 3d 0h',
  ])
})

test('an Enterprise account reads as its spend cap', () => {
  const usage = parseUsage({
    five_hour: null,
    spend: {
      enabled: true,
      used: { amount_minor: 44141, currency: 'USD', exponent: 2 },
      limit: { amount_minor: 300000, currency: 'USD', exponent: 2 },
    },
  })

  expect(usageLines(usage, now)).toEqual(['Monthly spend: $2,558.59 left of $3,000.00 (15% used)'])
})

test('extra_usage stands in when spend is missing', () => {
  const usage = parseUsage({ extra_usage: { is_enabled: true, monthly_limit: 10000, used_credits: 2500, decimal_places: 2 } })

  expect(usage.spend).toEqual({ used: 25, limit: 100, currency: 'USD' })
})

test('team and enterprise plans are company accounts', () => {
  expect(kindOf({ organizationType: 'claude_enterprise' })).toBe('company')
  expect(kindOf({ organizationType: 'claude_team' })).toBe('company')
  expect(kindOf({ organizationType: 'claude_max' })).toBe('personal')
  expect(kindOf({})).toBe('personal')
})

test('arguments', () => {
  expect(parseArgs('')).toEqual({ action: 'list' })
  expect(parseArgs(' work ')).toEqual({ action: 'switch', name: 'work' })
  expect(parseArgs('save me personal')).toEqual({ action: 'save', name: 'me', kind: 'personal' })
  expect(parseArgs('save me')).toEqual({ action: 'save', name: 'me', kind: undefined })
  expect(parseArgs('rm me')).toEqual({ action: 'remove', name: 'me' })
})

test('secrets go to security as UTF-8 hex', () => {
  expect(hex('{"a":1}')).toBe('7b2261223a317d')
  expect(hex('é')).toBe('c3a9')
  expect(untilReset(undefined, now)).toBe('')
})
