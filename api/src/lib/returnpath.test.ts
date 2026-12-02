import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeReturnPath } from './returnpath.js';

test('safeReturnPath keeps a path on this site', () => {
  assert.equal(safeReturnPath('/'), '/');
  assert.equal(safeReturnPath('/groups/1'), '/groups/1');
  assert.equal(safeReturnPath('/groups/1?month=2026-11#top'), '/groups/1?month=2026-11#top');
  assert.equal(safeReturnPath('/%CE%B1'), '/%CE%B1');
});

test('safeReturnPath refuses other sites and odd input', () => {
  for (const bad of [
    undefined,
    null,
    42,
    ['/groups/1'],
    { to: '/' },
    '',
    'groups/1',
    'https://evil.example/',
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    '/ok\\..\\x',
    '/a b',
    '/a\tb',
    '/a\nb',
    '/a\u0000b',
    '/a\u007fb',
    '/' + 'a'.repeat(2000),
    // resolve to a path starting with "//"
    '/.//evil.example',
    '/..//evil.example',
    '/x/..//evil.example',
    '/%2e//evil.example',
  ]) {
    assert.equal(safeReturnPath(bad), '/', JSON.stringify(bad));
  }
});

test('safeReturnPath never sends the browser back into the API', () => {
  for (const api of [
    '/api',
    '/api/',
    '/api/auth/access/return',
    '/API/health',
    '/api?x=1',
    '/api#x',
    // dot segments, resolved by the browser
    '/./api/x',
    '/%2e/api/x',
    '/%2E%2E/api/x',
    '/x/../api/x',
    // escapes that nginx decodes before routing
    '/api%2fx',
    '/%61pi/x',
    '/..%2fapi/x',
    '/x%2f..%2fapi/y',
    '/%2f%2fapi/x',
    // malformed escape
    '/a%E0%A4%A',
    // decoded backslash / control characters
    '/%09/',
    '/a%5Cb%2F..%2Fapi%2Fy',
    '/%2Fapi/%2e.%09',
  ]) {
    assert.equal(safeReturnPath(api), '/', api);
  }
  assert.equal(safeReturnPath('/apis'), '/apis');
  assert.equal(safeReturnPath('/x/api/y'), '/x/api/y');
  assert.equal(safeReturnPath('/groups/./1'), '/groups/./1');
});
