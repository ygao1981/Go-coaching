const LETTERS = 'ABCDEFGHJKLMNOPQRST';
const MODE_LABELS = { teaching: '陪伴辅导', record: '独立练习记谱', review: '回看复盘' };

function coordinate(x, y, size) {
  if (x == null && y == null) return '停一手';
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size || size > 19) return '未知落点';
  return LETTERS[x] + (size - y);
}

function dateText(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function textOf(value, fallback = '') {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(item => textOf(item)).filter(Boolean).join('；');
  if (value && typeof value === 'object') return textOf(value.text || value.message || value.summary || value.description || value.title || value.label || value.name || value.tag, fallback);
  return fallback;
}

function gameView(game) {
  return Object.assign({}, game, {
    modeLabel: MODE_LABELS[game.mode] || '棋谱',
    statusLabel: game.status === 'finished' ? '已结束' : '记录中',
    dateLabel: dateText(game.updated_at || game.created_at),
    moveCount: Array.isArray(game.moves) ? game.moves.length : (game.move_count || 0),
    resultLabel: resultText(game.result)
  });
}

function resultText(value) {
  if (!value || value === '?') return '未填写结果';
  if (value === '0' || value === 'Draw') return '和棋';
  if (/^B\+/.test(value)) return '黑棋胜' + scoreSuffix(value.slice(2));
  if (/^W\+/.test(value)) return '白棋胜' + scoreSuffix(value.slice(2));
  return String(value);
}

function scoreSuffix(value) {
  if (/^R(esign)?$/i.test(value)) return '（认输）';
  if (/^T(ime)?$/i.test(value)) return '（超时）';
  if (/^\d+(\.\d+)?$/.test(value)) return ' ' + value + ' 目';
  return '';
}

function rankText(value) {
  if (value === 'beginner') return '入门';
  if (/^\d+k$/.test(value || '')) return value.slice(0, -1) + '级';
  if (/^[1-9]d$/.test(value || '')) return value.slice(0, -1) + '段';
  return value || '未设置';
}

function engineText(engine) {
  if (engine && engine.available && /katago/i.test(engine.name || '')) return 'KataGo 分析可用';
  return '基础教学模式';
}

function analysisView(analysis, size) {
  const candidates = (analysis.candidates || []).slice(0, 3).map((item, index) => {
    const move = item.move || {};
    const pv = Array.isArray(item.pv) ? item.pv.map(step => {
      if (typeof step === 'string') return /^pass$/i.test(step) ? '停一手' : step;
      if (Array.isArray(step)) return textOf(step[1]);
      return step && step.coordinate ? step.coordinate : coordinate(step && step.x, step && step.y, size);
    }) : [];
    return Object.assign({}, item, {
      label: String.fromCharCode(65 + index),
      coordinateLabel: item.coordinate || coordinate(move.x, move.y, size),
      reasonLabel: textOf(item.reason, '比较这手之后双方的气与连接。'),
      pvLabel: pv.join(' → '),
      visitsLabel: Number.isFinite(item.visits) ? String(item.visits) : ''
    });
  });
  const intent = analysis.intent || {};
  return Object.assign({}, analysis, {
    engineLabel: analysis.engine === 'record_only' ? '独立练习记谱' : analysis.engine_label || (analysis.engine === 'katago' ? 'KataGo 引擎分析' : '基础教学'),
    intentText: textOf(intent.text || intent),
    evidenceText: textOf(intent.evidence),
    uncertaintyText: textOf(intent.uncertainty),
    candidates,
    warnings: (analysis.warnings || []).map(item => textOf(item)).filter(Boolean)
  });
}

function reportView(report) {
  if (!report) return null;
  const items = (report.items || []).map(item => Object.assign({}, item, {
    detailText: textOf(item.detail),
    lossText: Number.isFinite(item.loss) ? item.loss.toFixed(1) + ' 目（引擎估计）' : ''
  }));
  return Object.assign({}, report, {
    items,
    coverageText: textOf(report.coverage, '这里只复盘本次选取的局面，不代表已检查每一手。'),
    nextExerciseText: textOf(report.next_exercise),
    tagsText: textOf(report.tags),
    warnings: (report.warnings || []).map(item => textOf(item)).filter(Boolean)
  });
}

module.exports = { LETTERS, MODE_LABELS, coordinate, dateText, textOf, gameView, resultText, rankText, engineText, analysisView, reportView };
