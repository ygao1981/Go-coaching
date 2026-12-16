const api = require('../../utils/api');
const view = require('../../utils/presentation');

Page({
  data: { id: '', puzzle: null, board: [], loading: true, busy: false, error: '', pending: null, result: null, markers: [], solutionVisible: false },
  onLoad(options) { this.setData({ id: options.id || '' }); this.load(); },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const puzzle = await api.request('/puzzles/' + encodeURIComponent(this.data.id));
      const board = Array.from({ length: puzzle.size }, () => Array(puzzle.size).fill(null));
      (puzzle.initial_stones || []).forEach(stone => { board[stone.y][stone.x] = stone.color; });
      this.setData({ puzzle, board, pending: null, result: null, markers: [], solutionVisible: false, playerLabel: puzzle.to_play === 'B' ? '黑棋' : '白棋' });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ loading: false }); }
  },
  onPoint(event) {
    if (this.data.busy || (this.data.result && this.data.result.correct)) return;
    const { x, y } = event.detail;
    if (this.data.board[y][x]) { wx.showToast({ title: '请选择一个空点', icon: 'none' }); return; }
    this.setData({ pending: { x, y, color: this.data.puzzle.to_play, label: view.coordinate(x, y, this.data.puzzle.size) }, markers: [], solutionVisible: false });
  },
  async submit() {
    if (!this.data.pending || this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      if (!(await api.ensureConsent())) return;
      const point = this.data.pending;
      const result = await api.request('/puzzles/' + this.data.id + '/attempt', { method: 'POST', data: { x: point.x, y: point.y } });
      this.setData({ result, pending: null, markers: result.correct ? [{ x: point.x, y: point.y, label: '✓' }] : [], answerLabel: point.label });
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },
  showSolution() {
    const solution = this.data.result && this.data.result.solution;
    if (!Array.isArray(solution)) return;
    this.setData({ solutionVisible: true, markers: solution.map((p, i) => ({ x: p[0], y: p[1], label: String.fromCharCode(65 + i) })), solutionText: solution.map(p => view.coordinate(p[0], p[1], this.data.puzzle.size)).join('、') });
  },
  reset() { this.setData({ pending: null, result: null, markers: [], solutionVisible: false, error: '' }); },
  goBack() { wx.navigateBack({ delta: 1, fail: () => wx.switchTab({ url: '/pages/practice/index' }) }); }
});
