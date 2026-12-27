// Tap-to-move chessboard (DOM grid). Piece art: cburnett (CC BY-SA 3.0, as used by Lichess).
import { Chess } from './vendor/chess.js';

const FILES = 'abcdefgh';
const pieceUrl = (p) => `assets/pieces/${p.color}${p.type.toUpperCase()}.svg`;

export class Board {
  constructor(el, { onMove, askPromotion } = {}) {
    this.el = el;
    this.onMove = onMove;
    this.askPromotion = askPromotion;
    this.sel = null;
    this.state = { fen: new Chess().fen(), orientation: 'w', lastMove: null, interactive: false, bad: [], coords: true };
    this.el.innerHTML = '<div class="board"></div>';
    this.grid = this.el.firstChild;
    this.grid.addEventListener('click', (e) => {
      const sq = e.target.closest('.sq');
      if (sq) this._tap(sq.dataset.sq);
    });
    this.render();
  }

  set(s) {
    const fenChanged = s.fen && s.fen !== this.state.fen;
    Object.assign(this.state, s);
    if (fenChanged || !this.state.interactive) this.sel = null;
    this.render();
  }

  _game() { return new Chess(this.state.fen); }

  async _tap(sq) {
    if (!this.state.interactive) return;
    const g = this._game();
    const p = g.get(sq);
    if (this.sel) {
      const moves = g.moves({ square: this.sel, verbose: true }).filter((m) => m.to === sq);
      if (moves.length) {
        let promotion;
        if (moves[0].promotion) {
          promotion = this.askPromotion ? await this.askPromotion(g.turn()) : 'q';
          if (!promotion) { this.sel = null; this.render(); return; }
        }
        const from = this.sel;
        this.sel = null;
        this.render();
        this.onMove?.({ from, to: sq, promotion });
        return;
      }
    }
    this.sel = p && p.color === g.turn() && p.color === this.state.interactive ? sq : null;
    this.render();
  }

  render() {
    const { fen, orientation, lastMove, bad, coords } = this.state;
    const g = new Chess(fen);
    const targets = new Map();
    if (this.sel) for (const m of g.moves({ square: this.sel, verbose: true })) targets.set(m.to, !!m.captured);
    let checkSq = null;
    if (g.inCheck()) {
      for (const row of g.board()) for (const s of row) if (s && s.type === 'k' && s.color === g.turn()) checkSq = s.square;
    }
    const badSet = new Set(bad || []);
    let html = '';
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const file = orientation === 'w' ? f : 7 - f;
        const rank = orientation === 'w' ? 8 - r : r + 1;
        const sq = FILES[file] + rank;
        const light = (file + rank) % 2 === 1;
        const p = g.get(sq);
        const cls = ['sq', light ? 'l' : 'd'];
        if (lastMove && (lastMove.from === sq || lastMove.to === sq)) cls.push('last');
        if (this.sel === sq) cls.push('sel');
        if (checkSq === sq) cls.push('check');
        if (badSet.has(sq)) cls.push('bad');
        let inner = '';
        if (p) inner += `<div class="pc" style="background-image:url(${pieceUrl(p)})"></div>`;
        if (targets.has(sq)) inner += targets.get(sq) ? '<div class="ring"></div>' : '<div class="dot"></div>';
        if (coords) {
          if (r === 7) inner += `<span class="cf">${FILES[file]}</span>`;
          if (f === 0) inner += `<span class="cr">${rank}</span>`;
        }
        html += `<div class="${cls.join(' ')}" data-sq="${sq}">${inner}</div>`;
      }
    }
    this.grid.innerHTML = html;
  }
}

export { pieceUrl };
