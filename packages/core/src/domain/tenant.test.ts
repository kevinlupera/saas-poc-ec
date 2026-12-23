import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidTenantFilterError, parseTenantListFilter, TENANT_PAGE_SIZE } from './tenant.ts'

test('defaults: first page of 25, no filters', () => {
  assert.deepEqual(parseTenantListFilter({}), { status: undefined, plan: undefined, vertical: undefined, query: undefined, page: 1, pageSize: TENANT_PAGE_SIZE.default })
})

test('query strings are trimmed and parsed; blank means no filter', () => {
  assert.deepEqual(parseTenantListFilter({ status: 'suspended', plan: ' none ', vertical: 'barberia', query: '  ana@ ', page: '3', pageSize: '50' }), {
    status: 'suspended',
    plan: 'none',
    vertical: 'barberia',
    query: 'ana@',
    page: 3,
    pageSize: 50,
  })
  assert.equal(parseTenantListFilter({ query: '   ' }).query, undefined)
})

test('unknown status, bad pages and oversized text are rejected', () => {
  for (const input of [{ status: 'moroso' }, { page: '0' }, { page: '1.5' }, { page: 'x' }, { pageSize: '101' }, { query: 'x'.repeat(101) }, { plan: ['a'] }]) {
    assert.throws(() => parseTenantListFilter(input), InvalidTenantFilterError, JSON.stringify(input))
  }
})
