/* Deterministic, deliberately narrow coordinate parsing. No fuzzy guessing. */
(function (global) {
  'use strict';
  const columns = 'ABCDEFGHJKLMNOPQRST';
  const digits = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
  function number(text) {
    if (/^[1-9][0-9]?$/.test(text)) return Number(text);
    if (Object.prototype.hasOwnProperty.call(digits, text)) return digits[text];
    if (text === '十') return 10;
    if (/^十[一二三四五六七八九]$/.test(text)) return 10 + digits[text[1]];
    if (/^二十$/.test(text)) return 20;
    throw new Error('数字没有识别清楚，请使用 1 至 19 的数字。');
  }
  function color(text, expectedColor) {
    const value = text ? (/^(黑|B)/i.test(text) ? 'B' : 'W') : expectedColor;
    if (!['B', 'W'].includes(value)) throw new Error('请先确认当前应该录入黑棋还是白棋。');
    if (expectedColor && value !== expectedColor) {
      throw new Error(`当前应该录入${expectedColor === 'B' ? '黑' : '白'}棋，你输入的是${value === 'B' ? '黑' : '白'}棋。请先核对上一手。`);
    }
    return value;
  }
  function parse(input, options = {}) {
    const { size = 19, expectedColor } = options;
    if (![9, 13, 19].includes(size)) throw new Error('请先选择 9、13 或 19 路棋盘。');
    if (typeof input !== 'string' || !input.trim() || input.length > 80) throw new Error('请输入一个清楚的落点，例如“D4”或“第4行第3列”。');
    const text = input.trim().replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 65248)).replace(/\s+/g, '').replace(/[。．.!！?？,，、；;：:]+$/g, '');
    let match, x, y, c, source;
    const pass = /^(黑棋?|白棋?|B|W)?(?:停一手|停着|PASS)$/i.exec(text);
    if (pass) {
      c = color(pass[1], expectedColor);
      return { move: { color: c, x: null, y: null }, coordinate: 'pass', label: `${c === 'B' ? '黑' : '白'}棋停一手`, row: null, column: null, source: 'pass' };
    }
    if ((match = /^(黑棋?|白棋?|B|W)?([A-HJ-T])([1-9][0-9]?|[一二三四五六七八九十]{1,3})$/i.exec(text))) {
      c = color(match[1], expectedColor);
      x = columns.indexOf(match[2].toUpperCase());
      y = size - number(match[3]);
      source = 'gtp';
    } else if ((match = /^(黑棋?|白棋?|B|W)?第([1-9][0-9]?|[一二三四五六七八九十两]{1,3})行第([1-9][0-9]?|[一二三四五六七八九十两]{1,3})列$/i.exec(text))) {
      c = color(match[1], expectedColor);
      y = number(match[2]) - 1;
      x = number(match[3]) - 1;
      source = 'row-column';
    } else {
      throw new Error('没有识别成唯一落点。请键入“D4”“白Q16”，或“第4行第3列”（从上、从左数）。不使用 I 列。');
    }
    if (x < 0 || y < 0 || x >= size || y >= size) throw new Error(`这个落点超出 ${size} 路棋盘，请重新核对。`);
    const coordinate = columns[x] + (size - y);
    return { move: { color: c, x, y }, coordinate, label: `${c === 'B' ? '黑' : '白'}棋 ${coordinate}`, row: y + 1, column: x + 1, source };
  }
  global.GoCoordinates = Object.freeze({ parse });
})(window);
