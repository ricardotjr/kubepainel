import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, stringify } from '../lib/json.mjs';
import { toYAML } from '../public/yaml.js';

test('inteiros além de 2^53 não mudam de valor', () => {
  const text = '{"id":9007199254740993,"min":-9223372036854775808,"num":3,"f":0.5,"s":"9007199254740993"}';
  assert.equal(stringify(parse(text)), text);
  assert.match(toYAML(parse(text)), /^id: 9007199254740993\nmin: -9223372036854775808\nnum: 3\nf: 0.5\ns: "9007199254740993"\n$/);
});
