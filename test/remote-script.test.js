import test from 'node:test';
import assert from 'node:assert/strict';
import { literalValue, parseAssignments, parseJsonOrJsonp } from '../server/data/remote-script.js';

test('parseAssignments extracts only allowlisted literal values', () => {
  const source = `
    var ignored = dangerous();
    var fS_name = "测试基金";
    var Data_netWorthTrend = [{ x: 1704067200000, y: 1.25, unitMoney: "" }];
  `;
  const result = parseAssignments(source, ['fS_name', 'Data_netWorthTrend']);
  assert.equal(result.fS_name, '测试基金');
  assert.equal(result.Data_netWorthTrend[0].x, 1704067200000);
  assert.equal(result.Data_netWorthTrend[0].y, 1.25);
  assert.equal(result.Data_netWorthTrend[0].unitMoney, '');
  assert.equal(result.ignored, undefined);
});

test('parseAssignments rejects executable values in allowlisted variables', () => {
  assert.throws(
    () => parseAssignments('var allowed = globalThis.process.exit();', ['allowed']),
    /unsafe value/i,
  );
});

test('parseJsonOrJsonp accepts JSON and a single literal JSONP argument', () => {
  assert.deepEqual(parseJsonOrJsonp('{"ok":true}'), { ok: true });
  const jsonp = parseJsonOrJsonp('callback({ ok: true, rows: [1, 2] });');
  assert.equal(jsonp.ok, true);
  assert.deepEqual(jsonp.rows, [1, 2]);
});

test('literalValue rejects member access and calls', () => {
  assert.throws(() => literalValue({ type: 'CallExpression' }), /not allowed/i);
  assert.throws(() => literalValue({ type: 'MemberExpression' }), /not allowed/i);
});
