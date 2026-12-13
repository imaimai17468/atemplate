import assert from 'node:assert/strict';
import { test } from 'node:test';

import { authorityPort, defaultPort } from '../src/commands.ts';

test('検証用のポートは ATEMPLATE_PORT、無ければ 3100', () => {
  assert.equal(defaultPort({}), '3100');
  assert.equal(defaultPort({ ATEMPLATE_PORT: '' }), '3100');
  assert.equal(defaultPort({ ATEMPLATE_PORT: '7210' }), '7210');
});

test('ATEMPLATE_PORT がポート番号でなければ失敗する', () => {
  assert.throws(() => defaultPort({ ATEMPLATE_PORT: 'abc' }), /ATEMPLATE_PORT/);
  assert.throws(() => defaultPort({ ATEMPLATE_PORT: '70000' }), /ATEMPLATE_PORT/);
  assert.throws(() => defaultPort({ ATEMPLATE_PORT: '0' }), /ATEMPLATE_PORT/);
});

test('authority のポートは ATEMPLATE_AUTHORITY_PORT。無ければ指定しない', () => {
  assert.deepEqual(authorityPort({}), {});
  assert.deepEqual(authorityPort({ ATEMPLATE_AUTHORITY_PORT: '7310' }), { authorityPort: 7310 });
  assert.throws(() => authorityPort({ ATEMPLATE_AUTHORITY_PORT: 'x' }), /ATEMPLATE_AUTHORITY_PORT/);
});
