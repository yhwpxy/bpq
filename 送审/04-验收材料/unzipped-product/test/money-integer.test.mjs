// test/money-integer.test.mjs — AC-10 NFR-02 金额整数分存储与运算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertIntegerCents, yuanToCents, addCents, subCents, mulCents, sumCents, formatCents,
} from '../src/shared/money.mjs';

test('NFR-02 元字符串精确转整数分（无浮点误差）', () => {
  assert.equal(yuanToCents('12.34'), 1234);
  assert.equal(yuanToCents('0.01'), 1);
  assert.equal(yuanToCents('100'), 10000);
  assert.equal(yuanToCents('9.99'), 999);
});

test('NFR-02 拒绝浮点参与金额运算', () => {
  assert.throws(() => assertIntegerCents(0.1));
  assert.throws(() => assertIntegerCents(NaN));
  assert.throws(() => yuanToCents('12.345'));
  assert.throws(() => yuanToCents('abc'));
});

test('NFR-02 整数分加减乘与求和', () => {
  assert.equal(addCents(100, 25), 125);
  assert.equal(subCents(100, 25), 75);
  assert.equal(mulCents(199, 3), 597);
  assert.equal(sumCents([1, 2, 3]), 6);
});

test('NFR-02 金额格式化仅用于展示', () => {
  assert.equal(formatCents(1234), '12.34');
  assert.equal(formatCents(5), '0.05');
});

test('NFR-02 大额整数分无精度丢失', () => {
  const big = 99999999999; // 999,999,999.99 元
  assert.equal(addCents(big, 1), 100000000000);
});
