import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const context = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync(new URL('../web/coordinates.js', import.meta.url), 'utf8'), context);
const parse = context.window.GoCoordinates.parse;
const clean = value => JSON.parse(JSON.stringify(value));
assert.deepEqual(clean(parse('黑D4', { size: 19, expectedColor: 'B' }).move), { color: 'B', x: 3, y: 15 });
assert.deepEqual(clean(parse('白 Q16', { size: 19, expectedColor: 'W' }).move), { color: 'W', x: 15, y: 3 });
assert.deepEqual(clean(parse('第4行第3列', { size: 19, expectedColor: 'W' }).move), { color: 'W', x: 2, y: 3 });
assert.equal(parse('黑Ｄ４。', { size: 19, expectedColor: 'B' }).coordinate, 'D4');
assert.equal(parse('白Q十六', { size: 19, expectedColor: 'W' }).coordinate, 'Q16');
assert.equal(parse('黑棋第十行第三列', { size: 19, expectedColor: 'B' }).coordinate, 'C10');
assert.equal(parse('白停一手', { size: 9, expectedColor: 'W' }).move.x, null);
assert.deepEqual(clean(parse('D4', { size: 19, expectedColor: 'W' }).move), { color: 'W', x: 3, y: 15 });
assert.deepEqual(clean(parse('B4', { size: 19, expectedColor: 'W' }).move), { color: 'W', x: 1, y: 15 });
assert.equal(parse('Q16', { size: 19, expectedColor: 'B' }).coordinate, 'Q16');
assert.equal(parse('B停着', { size: 19, expectedColor: 'B' }).move.x, null);
assert.throws(() => parse('B停着', { size: 19, expectedColor: 'W' }), /当前应该录入白棋/);
assert.throws(() => parse('D4', { size: 19 }), /确认/);
for (const text of ['黑I4', '黑D4白Q16', '黑D4或者D5', '黑D0', '黑D20', '第0行第3列', '第4行第20列', '黑底四', '我觉得应该往下长', '黑D4还有其他话', 'W4', 'D4Q16', 'I4', 'B']) {
  assert.throws(() => parse(text, { size: 19, expectedColor: 'B' }), undefined, text);
}
assert.throws(() => parse('黑D4', { size: 19, expectedColor: 'W' }), /当前应该录入白棋/);
assert.throws(() => parse('白Q16', { size: 9, expectedColor: 'W' }), /超出/);
assert.throws(() => parse('第4行第3列', { size: 19 }), /确认/);
console.log('Coordinate parser: 30 deterministic positive/negative checks passed (no speech-service claim).');
