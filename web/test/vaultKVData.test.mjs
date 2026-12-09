import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KVDataError, kvDataToRows, kvRowsToData, maskKVData, normalizeKVDirectory, parentKVDirectory, parseKVData } from '../src/features/vault/kvData.ts';

const failsWith = (code) => (error) => error instanceof KVDataError && error.code === code;

describe('Vault KV 数据模式转换', () => {
  it('JSON 与表单往返保留全部 JSON 类型和多行字符串', () => {
    const source = '{"password":"line 1\\nline 2","port":5432,"tls":true,"disabled":false,"empty":null,"replicas":[1,"2",false,null],"nested":{"retry":3,"tags":["a"]}}';
    const data = parseKVData(source);
    const rows = kvDataToRows(data);
    assert.deepEqual(rows.map((row) => row.type), ['string', 'number', 'boolean', 'boolean', 'null', 'array', 'object']);
    assert.deepEqual(kvRowsToData(rows), data);
    assert.deepEqual(parseKVData(JSON.stringify(kvRowsToData(rows))), data);
  });

  it('只将明确选择 string 类型的数字文本和空值作为字符串', () => {
    assert.deepEqual(kvRowsToData([
      { key: 'token', value: '00123', type: 'string' },
      { key: 'blank', value: '', type: 'string' },
      { key: 'count', value: '0', type: 'number' },
      { key: 'nil', value: 'null', type: 'null' },
    ]), { token: '00123', blank: '', count: 0, nil: null });
  });

  it('拒绝无效 JSON、非对象顶层和不能保存为 JSON 的数值', () => {
    for (const source of ['{', '{"a":}', '', '{"n":1e400}', '{"a":[1e400]}']) assert.throws(() => parseKVData(source), failsWith('invalid_json'));
    for (const source of ['null', '[]', '1', 'false', '"value"']) assert.throws(() => parseKVData(source), failsWith('not_object'));
    assert.deepEqual(parseKVData('{}'), {});
  });

  it('拒绝重复键、无键名的值和与类型不符的字段，避免静默覆盖', () => {
    assert.throws(() => kvRowsToData([{ key: 'a', value: '1', type: 'string' }, { key: 'a', value: '2', type: 'string' }]), failsWith('duplicate_key'));
    assert.throws(() => kvRowsToData([{ key: '', value: 'lost', type: 'string' }]), failsWith('empty_key'));
    for (const [type, value] of [['number', '"123"'], ['number', '1e400'], ['boolean', '1'], ['null', '"null"'], ['object', '[]'], ['array', '{}'], ['object', '{"n":1e400}']]) {
      assert.throws(() => kvRowsToData([{ key: 'a', value, type }]), failsWith('invalid_value'));
    }
    assert.deepEqual(kvRowsToData([{ key: '', value: '', type: 'string' }]), {});
  });

  it('保留特殊键名和已有键的空白，避免原型赋值或意外改名', () => {
    const data = parseKVData('{"__proto__":{"polluted":true},"constructor":12," spaced ":"v"}');
    const result = kvRowsToData(kvDataToRows(data));
    assert.deepEqual(result, data);
    assert.equal(Object.hasOwn(result, '__proto__'), true);
    assert.equal({}.polluted, undefined);
  });

  it('保留 JSON 中已有的空键名，同时仍校验新建的无键名表单行', () => {
    for (const value of ['', 'value', null, { nested: true }]) {
      const data = { '': value };
      assert.deepEqual(kvRowsToData(kvDataToRows(data)), data);
    }
    assert.throws(() => kvRowsToData([{ key: '', value: 'value', type: 'string' }]), failsWith('empty_key'));
  });

  it('默认掩码不会包含任何字段原值，包括嵌套对象', () => {
    const source = { password: 'sensitive-value', nested: { token: 'nested-value' }, count: 55 };
    const masked = maskKVData(source);
    assert.deepEqual(Object.keys(JSON.parse(masked)), Object.keys(source));
    assert.doesNotMatch(masked, /sensitive-value|nested-value|55/);
  });
});

describe('Vault KV 目录与 Secret 路径', () => {
  it('规范化根目录和多层目录，父目录不包含 Secret 名称', () => {
    assert.equal(normalizeKVDirectory(' /apps/db/ '), 'apps/db');
    assert.equal(parentKVDirectory('/apps/db/password/'), 'apps/db');
    assert.equal(parentKVDirectory('password'), '');
    assert.equal(parentKVDirectory('/'), '');
  });
});
