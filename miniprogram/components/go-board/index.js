const { LETTERS } = require('../../utils/presentation');

Component({
  properties: {
    size: { type: Number, value: 19 },
    board: { type: Array, value: [] },
    lastMove: { type: Object, value: null },
    pending: { type: Object, value: null },
    markers: { type: Array, value: [] },
    readonly: { type: Boolean, value: false }
  },
  data: { canvasHeight: 340 },
  observers: {
    'size, board, lastMove, pending, markers'() { this.draw(); }
  },
  lifetimes: {
    ready() { this.initialize(); },
    detached() { this._canvas = null; this._ctx = null; }
  },
  pageLifetimes: { resize() { this.initialize(); } },
  methods: {
    initialize() {
      this.createSelectorQuery().select('#go-canvas').fields({ node: true, size: true }).exec(results => {
        const info = results && results[0];
        if (!info || !info.node || !info.width) return;
        const system = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        const dpr = system.pixelRatio || 1;
        this._width = info.width;
        this._canvas = info.node;
        this._canvas.width = Math.round(info.width * dpr);
        this._canvas.height = Math.round(info.width * dpr);
        this._ctx = this._canvas.getContext('2d');
        this._ctx.scale(dpr, dpr);
        this.setData({ canvasHeight: info.width });
        this.draw();
      });
    },
    metrics() {
      const width = this._width || 340;
      const pad = width < 320 ? 18 : 22;
      return { width, pad, step: (width - pad * 2) / (this.data.size - 1) };
    },
    draw() {
      if (!this._ctx) return;
      const ctx = this._ctx;
      const { width, pad, step } = this.metrics();
      const size = this.data.size;
      if (size < 2 || size > 19) return;
      ctx.clearRect(0, 0, width, width);
      ctx.fillStyle = '#E8C88F';
      ctx.fillRect(0, 0, width, width);
      ctx.strokeStyle = '#8B6B3E';
      ctx.lineWidth = .7;
      for (let i = 0; i < size; i++) {
        const p = pad + i * step;
        ctx.beginPath(); ctx.moveTo(pad, p); ctx.lineTo(width - pad, p); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(p, pad); ctx.lineTo(p, width - pad); ctx.stroke();
      }
      ctx.font = (size === 19 ? '9' : '10') + 'px sans-serif';
      ctx.fillStyle = '#77633D'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let i = 0; i < size; i++) {
        ctx.fillText(LETTERS[i], pad + i * step, 9);
        ctx.fillText(String(size - i), 8, pad + i * step);
      }
      const stars = size === 19 ? [3, 9, 15] : size === 13 ? [3, 6, 9] : size === 9 ? [2, 4, 6] : [];
      for (const y of stars) for (const x of stars) {
        if (size !== 19 && (x === stars[1] || y === stars[1]) && !(x === stars[1] && y === stars[1])) continue;
        ctx.beginPath(); ctx.arc(pad + x * step, pad + y * step, 2.2, 0, Math.PI * 2); ctx.fill();
      }
      const board = this.data.board || [];
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const color = board[y] && board[y][x];
        if (color === 'B' || color === 'W') this.stone(x, y, color, 1);
      }
      const last = this.data.lastMove;
      if (last && Number.isInteger(last.x) && Number.isInteger(last.y)) {
        ctx.beginPath(); ctx.strokeStyle = '#BD8144'; ctx.lineWidth = 1.8;
        ctx.arc(pad + last.x * step, pad + last.y * step, Math.max(2, step * .15), 0, Math.PI * 2); ctx.stroke();
      }
      (this.data.markers || []).forEach((marker, index) => {
        if (!Number.isInteger(marker.x) || !Number.isInteger(marker.y) || marker.x < 0 || marker.y < 0 || marker.x >= size || marker.y >= size) return;
        const cx = pad + marker.x * step; const cy = pad + marker.y * step;
        ctx.fillStyle = '#2C7960'; ctx.beginPath(); ctx.arc(cx, cy, step * .4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#FFFFFF'; ctx.font = 'bold ' + Math.max(9, step * .5) + 'px sans-serif';
        ctx.fillText(marker.label || String.fromCharCode(65 + index), cx, cy + .4);
      });
      const pending = this.data.pending;
      if (pending && Number.isInteger(pending.x) && Number.isInteger(pending.y)) {
        this.stone(pending.x, pending.y, pending.color, .6);
        ctx.strokeStyle = '#26775B'; ctx.lineWidth = 2;
        ctx.strokeRect(pad + pending.x * step - step * .47, pad + pending.y * step - step * .47, step * .94, step * .94);
      }
    },
    stone(x, y, color, alpha) {
      const { pad, step } = this.metrics(); const ctx = this._ctx;
      const cx = pad + x * step; const cy = pad + y * step; const r = step * .44;
      ctx.save(); ctx.globalAlpha = alpha;
      ctx.shadowColor = 'rgba(70,48,20,.17)'; ctx.shadowBlur = 2; ctx.shadowOffsetY = 1;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
      const gradient = ctx.createRadialGradient(cx - r * .3, cy - r * .35, r * .1, cx, cy, r);
      gradient.addColorStop(0, color === 'B' ? '#505755' : '#FFFFFF');
      gradient.addColorStop(1, color === 'B' ? '#171F1B' : '#E8E8DC');
      ctx.fillStyle = gradient; ctx.fill(); ctx.shadowBlur = 0;
      ctx.strokeStyle = color === 'B' ? '#151E17' : '#C9C8B5'; ctx.lineWidth = .5; ctx.stroke(); ctx.restore();
    },
    onTouchEnd(event) {
      if (this.data.readonly) return;
      const touch = event.changedTouches && event.changedTouches[0];
      if (!touch) return;
      const emit = (localX, localY) => {
        const { pad, step } = this.metrics();
        const x = Math.round((localX - pad) / step); const y = Math.round((localY - pad) / step);
        if (x < 0 || x >= this.data.size || y < 0 || y >= this.data.size) return;
        if (Math.abs(localX - pad - x * step) > step * .55 || Math.abs(localY - pad - y * step) > step * .55) return;
        this.triggerEvent('point', { x, y });
      };
      if (Number.isFinite(touch.x) && Number.isFinite(touch.y)) emit(touch.x, touch.y);
      else this.createSelectorQuery().select('#go-canvas').boundingClientRect(rect => {
        if (rect) emit(touch.clientX - rect.left, touch.clientY - rect.top);
      }).exec();
    }
  }
});
