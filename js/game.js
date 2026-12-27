// GameSession: one game, whatever the opponent (persona, pupil, Lichess) and
// whatever the input (Cynus robot camera or on-screen taps).
import { Chess, START_FEN, placementOf, rotate180, detectMove, uciOf, moveFromUci, gameResult, drawReason, diffSquares } from './chessutil.js';
import { humanMove } from './human.js';
import { PupilPlayer } from './pupil.js';
import { openingName } from './book.js';
import { Emitter, sleep, log, uid } from './util.js';
import { applyPatches } from './vision.js';
import { expand, compress as compressArr } from './chessutil.js';

const START_PLACEMENT = placementOf(START_FEN);
const PIECE_IT = { p: 'pedone', n: 'cavallo', b: 'alfiere', r: 'torre', q: 'donna', k: 're' };

export class GameSession extends Emitter {
  /**
   * opts: {
   *   mode: 'persona' | 'pupil' | 'lichess',
   *   userColor: 'w' | 'b',
   *   opponent: { name, elo, subtitle, color, persona?, pupilState? },
   *   robot: CynusRobot | null, engine, clock: null | { minutes, inc },
   *   thinkSpeed, verifyRobotMoves,
   *   lichess, lichessGameId
   * }
   */
  constructor(opts) {
    super();
    Object.assign(this, opts);
    this.id = uid();
    this.game = new Chess();
    this.status = 'setup';
    this.result = null;
    this.reason = null;
    this.opening = null;
    this.orientation = null; // robot FEN orientation: 'normal' | 'rotated'
    this.clocks = opts.clock ? { w: opts.clock.minutes * 60000, b: opts.clock.minutes * 60000 } : null;
    this.turnStartedAt = null;
    this.message = '';
    this.mismatch = null;
    this.drawOffer = null; // 'opponent' when the opponent offers
    this.lastMove = null;
    this.evalTrail = [];
    this.patches = {}; // user-confirmed camera misreads: { sq: { real, readAs } }
    this.unsub = [];
    this.aborter = new AbortController();
    if (this.mode === 'pupil') this.pupil = new PupilPlayer(this.opponent.pupilState, this.engine);
    this.timer = setInterval(() => this._tick(), 200);
  }

  get oppColor() { return this.userColor === 'w' ? 'b' : 'w'; }
  get userToMove() { return this.game.turn() === this.userColor; }
  get history() { return this.game.history({ verbose: true }); }
  get useRobot() { return !!(this.robot && this.robot.connected); }

  _set(status, message = '') {
    this.status = status;
    this.message = message;
    this.emit('update');
  }

  // ---------------------------------------------------------------- start
  async start() {
    if (this.robot) {
      this.unsub.push(this.robot.on('clock', (p) => this.onRobotClock(p)));
      this.unsub.push(this.robot.on('newgame', () => this.emit('robotNewGame')));
      this.unsub.push(this.robot.on('reconnected', () => this.emit('toast', 'Robot riconnesso')));
      this.unsub.push(this.robot.on('connection', (s) => { if (s !== 'connected') this.emit('toast', 'Connessione con il robot persa: riconnessione…'); this.emit('update'); }));
    }
    if (this.mode === 'lichess') return this._startLichess();
    await this.engine.newGame().catch(() => {});
    if (this.useRobot) {
      await this.robot.applySetup({ robotColor: this.oppColor, clock: this.clock, web: true });
      await this.robot.display(`${this.opponent.name.slice(0, 7)} ${this.opponent.elo || ''}`.trim());
      const ok = await this.checkBoard(START_PLACEMENT);
      if (!ok) return;
    }
    this._beginPlay();
  }

  // Ask the robot to scan and compare with what the board should look like.
  async checkBoard(expected) {
    this._set('checking', 'Il robot controlla la scacchiera…');
    let r;
    try { r = await this.robot.scanConsensus({ min: 2, max: 3 }); } catch { this.mismatch = { expected, diff: [], scanFailed: true }; this._set('boardError', 'Il robot non ha risposto alla scansione.'); return false; }
    const orients = this.orientation ? [this.orientation] : ['normal', 'rotated'];
    let best = null;
    for (const o of orients) {
      const obs = o === 'rotated' ? rotate180(r.placement) : r.placement;
      const fixed = applyPatches(obs, this.patches, expected);
      const diff = diffSquares(fixed, expected);
      if (!best || diff.length < best.diff.length) best = { o, obs, diff };
    }
    if (!best.diff.length) {
      this.orientation = best.o;
      log('game', 'robot orientation', this.orientation);
      this.mismatch = null;
      return true;
    }
    this.mismatch = { expected, diff: best.diff, setup: true, observed: best.obs, orient: best.o, uncertain: r.uncertain };
    this._set('boardError', 'Sistema i pezzi come sullo schermo, poi tocca “Ricontrolla”.');
    return false;
  }

  // The user confirms the physical board is right and the camera is misreading
  // a few squares: remember the misreads and go on.
  acceptBoardAsIs() {
    const mm = this.mismatch;
    if (!mm || !mm.observed || !mm.expected || mm.diff.length > 4) return false;
    const o = expand(mm.observed), e = expand(mm.expected);
    for (const sq of mm.diff) {
      const i = (8 - +sq[1]) * 8 + 'abcdefgh'.indexOf(sq[0]);
      this.patches[sq] = { real: e[i], readAs: o[i] };
    }
    log('game', 'vision patches', JSON.stringify(this.patches));
    this.orientation = mm.orient || this.orientation || 'normal';
    this.mismatch = null;
    const resume = this._resumeAfterFix;
    if (resume) { this._resumeAfterFix = null; resume(); }
    else if (this.history.length === 0 && !this.startedAt) this._beginPlay();
    else this._afterMove();
    return true;
  }

  // drop corrections for squares whose content changed
  _cleanPatches() {
    const cur = expand(placementOf(this.game.fen()));
    for (const [sq, p] of Object.entries(this.patches)) {
      const i = (8 - +sq[1]) * 8 + 'abcdefgh'.indexOf(sq[0]);
      if (cur[i] !== p.real) delete this.patches[sq];
    }
  }

  // Move detection that honours the user-confirmed camera corrections.
  _detect(observed) {
    const before = placementOf(this.game.fen());
    if (applyPatches(observed, this.patches, before) === before) return { status: 'nochange' };
    if (Object.keys(this.patches).length) {
      for (const m of this.game.moves({ verbose: true })) {
        this.game.move(m);
        const pm = placementOf(this.game.fen());
        this.game.undo();
        if (applyPatches(observed, this.patches, pm) === pm) return { status: 'ok', move: m };
      }
    }
    return detectMove(this.game, applyPatches(observed, this.patches, before));
  }

  async recheckBoard() {
    const expected = placementOf(this.game.fen());
    if (await this.checkBoard(expected)) {
      if (this.history.length === 0 && this.status !== 'playing') this._beginPlay();
      else this._afterMove();
    }
  }

  _beginPlay() {
    this.startedAt = Date.now();
    this.emit('started');
    this._afterMove();
  }

  // ---------------------------------------------------------------- turn handling
  _afterMove() {
    const res = gameResult(this.game);
    if (res) {
      const reason = this.game.isCheckmate() ? 'scacco matto' : drawReason(this.game);
      return this._finish(res, reason);
    }
    this.turnStartedAt = Date.now();
    if (this.userToMove) {
      this._set('userTurn', this.useRobot ? 'Tocca a te: muovi sulla scacchiera e premi l’orologio.' : 'Tocca a te.');
    } else if (this.mode === 'lichess') {
      this._set('opponentTurn', `${this.opponent.name} sta pensando…`);
    } else {
      this._opponentMove();
    }
  }

  _tick() {
    if (!this.clocks || this.result || !this.turnStartedAt) return;
    if (!['userTurn', 'opponentTurn', 'thinking'].includes(this.status)) return;
    const side = this.game.turn();
    const left = this.clocks[side] - (Date.now() - this.turnStartedAt);
    if (left <= 0 && this.mode !== 'lichess') {
      this.clocks[side] = 0;
      const other = side === 'w' ? 'b' : 'w';
      const g = this.game;
      // flag with insufficient mating material for the other side = draw
      const pieces = g.board().flat().filter((s) => s && s.color === other).map((s) => s.type);
      const canMate = pieces.some((t) => ['q', 'r', 'p'].includes(t)) || pieces.length > 2;
      this._finish(canMate ? (side === 'w' ? '0-1' : '1-0') : '1/2-1/2', 'tempo scaduto');
    }
    this.emit('tick');
  }

  clockMs(color) {
    if (!this.clocks) return null;
    let v = this.clocks[color];
    if (this.turnStartedAt && !this.result && this.game.turn() === color && ['userTurn', 'opponentTurn', 'thinking'].includes(this.status)) v -= Date.now() - this.turnStartedAt;
    return Math.max(0, v);
  }

  _stopClock(color) {
    if (!this.clocks || !this.turnStartedAt || this.mode === 'lichess') return;
    this.clocks[color] -= Date.now() - this.turnStartedAt;
    this.clocks[color] += (this.clock.inc || 0) * 1000;
    this.turnStartedAt = null;
  }

  _applyMove(m, by) {
    const mv = this.game.move(m);
    this.lastMove = mv;
    this._cleanPatches();
    const name = openingName(this.history.map(uciOf));
    if (name) this.opening = name;
    this.emit('move', { move: mv, by });
    return mv;
  }

  // -------------------------------------------------------------- user input
  async onRobotClock(placement) {
    if (this.result || this._detecting) return;
    if (this.status === 'boardError' && this.mismatch?.setup) { this.recheckBoard(); return; }
    if (!this.userToMove || !['userTurn', 'mismatch'].includes(this.status)) {
      if (['robotMoving', 'thinking', 'opponentTurn'].includes(this.status)) {
        this.emit('toast', 'Aspetta: è il turno dell’avversario.');
        this.robot.audio('error').catch(() => {});
      }
      return;
    }
    this._detecting = true;
    try {
      let best = this._detectAll([placement]);
      if (best.status === 'mismatch') {
        // The camera may have misread: look again twice and vote before bothering the user.
        this.message = 'Controllo meglio la scacchiera…';
        this.emit('update');
        const more = await this.robot.scanConsensus({ min: 2, max: 2 }).catch(() => null);
        if (more) best = this._detectAll([placement, ...more.scans], true);
      }
      if (best.status === 'ok') { this.mismatch = null; this.userMove(best.move); return; }
      this.robot.audio('error').catch(() => {});
      if (best.status === 'nochange') {
        this.emit('toast', 'Non vedo nessuna mossa: muovi un pezzo e premi di nuovo l’orologio.');
        if (this.status === 'mismatch') this._set('userTurn', 'Tocca a te.');
        return;
      }
      this.mismatch = { diff: best.diff, suggestions: best.suggestions.map((s) => s.move), observed: best.observed };
      this.robot.display('ERRORE').catch(() => {});
      this._set('mismatch', 'Il robot non riconosce la posizione.');
    } finally {
      this._detecting = false;
    }
  }

  // Try each scan alone and, if several, their consensus. Returns the first success.
  _detectAll(scans, withConsensus = false) {
    const cands = [...scans];
    if (withConsensus && scans.length > 1) {
      // majority per square (a piece seen in any scan wins over "empty")
      const arrs = scans.map(expand);
      const out = [];
      for (let i = 0; i < 64; i++) {
        const v = {};
        for (const a of arrs) if (a[i] !== '.') v[a[i]] = (v[a[i]] || 0) + 1;
        const top = Object.entries(v).sort((a, b) => b[1] - a[1])[0];
        out.push(top ? top[0] : '.');
      }
      cands.push(out.join(''));
    }
    let best = null;
    for (const raw of cands) {
      const placement = raw.includes('/') ? raw : compressArr(raw.split(''));
      const orients = this.orientation ? [this.orientation] : ['normal', 'rotated'];
      for (const o of orients) {
        const p = o === 'rotated' ? rotate180(placement) : placement;
        const r = this._detect(p);
        if (r.status === 'ok') { this.orientation = o; return r; }
        r.observed = p;
        if (!best || (r.status === 'nochange' && best.status !== 'nochange') || (r.status === 'mismatch' && best.status === 'mismatch' && r.diff.length < best.diff.length)) best = r;
      }
    }
    return best;
  }

  // Called by robot detection, by on-screen taps, or by choosing a suggestion.
  async userMove(m) {
    if (this.result || !this.userToMove) return false;
    let mv;
    try { mv = this._applyMoveDry(m); } catch { return false; }
    if (!mv) return false;
    this.mismatch = null;
    if (this.mode === 'lichess') {
      if (this.clocks && this.turnStartedAt) this.clocks[this.userColor] -= Date.now() - this.turnStartedAt;
      this.turnStartedAt = Date.now();
      this._applyMove(mv, 'user');
      this._set('opponentTurn', 'Mossa inviata a Lichess…');
      try {
        await this.lichess.move(this.lichessGameId, uciOf(mv));
      } catch (e) {
        this.game.undo();
        this.lastMove = this.history[this.history.length - 1] || null;
        this.emit('toast', 'Lichess ha rifiutato la mossa: ' + e.message + '. Rimetti il pezzo com’era.');
        if (this.useRobot) this.robot.audio('error').catch(() => {});
        this._set('userTurn', 'Rimetti il pezzo e rigioca.');
      }
      return true;
    }
    this._stopClock(this.userColor);
    this._applyMove(mv, 'user');
    if (this.useRobot && this.clocks) this.robot.syncTime(this.clocks.b, this.clocks.w).catch(() => {});
    this._afterMove();
    return true;
  }

  _applyMoveDry(m) {
    const g = new Chess(this.game.fen());
    const mv = typeof m === 'string' ? moveFromUci(g, m) : g.move({ from: m.from, to: m.to, promotion: m.promotion });
    return mv ? { from: mv.from, to: mv.to, promotion: mv.promotion } : null;
  }

  // ---------------------------------------------------------- offline opponent
  async _opponentMove() {
    this._set('thinking', `${this.opponent.name} sta pensando…`);
    const t0 = Date.now();
    let r;
    try {
      if (this.mode === 'pupil') r = await this.pupil.chooseMove(this.game);
      else {
        const p = { ...this.opponent.persona.params, speed: this.opponent.persona.params.speed * this.thinkSpeed };
        r = await humanMove(this.game, this.engine, p, { myTimeMs: this.clockMs(this.oppColor), incMs: (this.clock?.inc || 0) * 1000 });
      }
    } catch (e) {
      log('game', 'engine error', e.message);
      this.emit('toast', 'Errore del motore, riprovo…');
      await sleep(500);
      if (!this.result) return this._opponentMove();
      return;
    }
    if (this.result || !r) return;

    // resign / evaluation tracking (persona only)
    if (this.mode === 'persona' && r.eval != null) {
      this.evalTrail.push(r.eval);
      const rc = this.opponent.persona.params.resignCp;
      const last = this.evalTrail.slice(-3);
      if (rc && last.length === 3 && last.every((e) => e < -rc) && this.history.length > 30) {
        return this._finish(this.userColor === 'w' ? '1-0' : '0-1', `${this.opponent.name} abbandona`);
      }
    }

    const wait = (this.mode === 'pupil' ? r.thinkMs * this.thinkSpeed : r.thinkMs) - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
    if (this.result) return;
    this._stopClock(this.oppColor);
    const mv = this._applyMove({ from: r.uci.slice(0, 2), to: r.uci.slice(2, 4), promotion: r.uci[4] }, 'opponent');
    await this._robotExecute(mv);
    if (this.result) return;
    this._afterMove();
  }

  async _robotExecute(mv) {
    if (!this.useRobot) return;
    this._set('robotMoving', 'Il robot sta muovendo…');
    try {
      await this.robot.move(uciOf(mv));
      const san = mv.san;
      this.robot.display(san).catch(() => {});
      if (this.clocks) this.robot.syncTime(this.clocks.b, this.clocks.w).catch(() => {});
      if (this.game.isCheckmate()) this.robot.audio('checkmate').catch(() => {});
      else if (this.game.inCheck()) this.robot.audio('check').catch(() => {});
      await this.robot.waitIdle();
      if (this.verifyRobotMoves) {
        const r = await this.robot.scan().catch(() => null);
        if (r) {
          const expected = placementOf(this.game.fen());
          const p = applyPatches(this.orientation === 'rotated' ? rotate180(r.placement) : r.placement, this.patches, expected);
          if (p !== expected) {
            this.mismatch = { diff: diffSquares(p, expected), robotFailed: true, expected, observed: p, orient: this.orientation };
            this._set('boardError', `Il robot non ha completato ${san}. Sistema i pezzi come sullo schermo e tocca “Ricontrolla”.`);
            await new Promise((res) => { this._resumeAfterFix = res; });
          }
        }
      }
    } catch (e) {
      log('game', 'robot move failed', e.message);
      this.emit('toast', `Il robot non ha potuto muovere: esegui tu ${mv.san} sulla scacchiera.`);
    }
  }

  // ------------------------------------------------------------------ lichess
  async _startLichess() {
    this._set('connecting', 'Collegamento alla partita Lichess…');
    const me = this.lichess.account?.id;
    let started = false;
    const onObj = async (o) => {
      if (o.type === 'gameFull') {
        this.lichessFull = o;
        const youWhite = o.white?.id === me;
        this.userColor = youWhite ? 'w' : 'b';
        const opp = youWhite ? o.black : o.white;
        this.opponent = {
          name: opp?.name || (opp?.aiLevel ? `Stockfish livello ${opp.aiLevel}` : 'Avversario'),
          elo: opp?.rating || null, title: opp?.title || null, subtitle: o.speed ? `Lichess · ${o.speed}` : 'Lichess', color: '#e8e8e8',
        };
        if (o.clock) { this.clock = { minutes: o.clock.initial / 60000, inc: o.clock.increment / 1000 }; this.clocks = { w: o.state.wtime, b: o.state.btime }; }
        if (o.initialFen && o.initialFen !== 'startpos') this.game.load(o.initialFen);
        this.initialFen = this.game.fen();
        if (this.useRobot) {
          await this.robot.applySetup({ robotColor: this.oppColor, clock: this.clock ? { minutes: Math.max(1, Math.round(this.clock.minutes)), inc: this.clock.inc } : null, web: true });
          this.robot.display(this.opponent.name.slice(0, 15)).catch(() => {});
        }
        await this._lichessState(o.state, { initial: true });
        if (!started) { started = true; this.emit('started'); }
      } else if (o.type === 'gameState') {
        await this._lichessState(o);
      } else if (o.type === 'opponentGone') {
        this.emit('toast', o.gone ? 'L’avversario si è disconnesso.' : 'L’avversario è tornato.');
      }
    };
    const run = async () => {
      for (let attempt = 0; !this.result && !this.aborter.signal.aborted; attempt++) {
        try {
          await this.lichess.streamGame(this.lichessGameId, (o) => { this._lq = (this._lq || Promise.resolve()).then(() => onObj(o)).catch((e) => log('lichess', e.message)); }, this.aborter.signal);
        } catch (e) {
          if (this.aborter.signal.aborted) return;
          log('lichess', 'game stream error', e.message);
          this.emit('toast', 'Connessione con Lichess interrotta, riconnessione…');
        }
        if (this.result) return;
        await sleep(Math.min(5000, 1000 * (attempt + 1)));
      }
    };
    run();
  }

  async _lichessState(s, { initial = false } = {}) {
    const moves = s.moves ? s.moves.split(' ') : [];
    const have = this.history.map(uciOf);
    // diverged (e.g. takeback): rebuild
    let common = 0;
    while (common < have.length && common < moves.length && have[common] === moves[common]) common++;
    if (common < have.length) {
      while (this.history.length > common) this.game.undo();
      this.emit('toast', 'Mossa ripresa su Lichess: sistema la scacchiera come sullo schermo.');
    }
    const fresh = moves.slice(this.history.length);
    if (this.clocks && s.wtime != null) { this.clocks.w = s.wtime; this.clocks.b = s.btime; }
    for (let i = 0; i < fresh.length; i++) {
      const g = new Chess(this.game.fen());
      const mv = moveFromUci(g, fresh[i]);
      if (!mv) { log('lichess', 'illegal from server?', fresh[i]); break; }
      const byOpp = this.game.turn() === this.oppColor;
      const applied = this._applyMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, byOpp ? 'opponent' : 'user');
      // Only the latest opponent move is played by the arm; on first load the board must already match.
      if (byOpp && !initial && i === fresh.length - 1) await this._robotExecute(applied);
    }
    this.drawOffer = (this.userColor === 'w' ? s.bdraw : s.wdraw) ? 'opponent' : null;
    if (s.status && s.status !== 'started' && s.status !== 'created') {
      const res = s.winner === 'white' ? '1-0' : s.winner === 'black' ? '0-1' : '1/2-1/2';
      const reasons = { mate: 'scacco matto', resign: 'abbandono', stalemate: 'stallo', timeout: 'tempo scaduto', outoftime: 'tempo scaduto', draw: 'patta', aborted: 'partita annullata', noStart: 'partita non iniziata', cheat: 'irregolarità', variantEnd: 'fine' };
      return this._finish(res, reasons[s.status] || s.status, { remote: true });
    }
    if (initial && this.useRobot) {
      const ok = await this.checkBoard(placementOf(this.game.fen()));
      if (!ok) return;
    }
    if (this.clocks && this.useRobot) this.robot.syncTime(this.clocks.b, this.clocks.w).catch(() => {});
    this.turnStartedAt = Date.now();
    if (this.userToMove) this._set('userTurn', this.useRobot ? 'Tocca a te: muovi sulla scacchiera e premi l’orologio.' : 'Tocca a te.');
    else this._set('opponentTurn', `${this.opponent.name} sta pensando…`);
  }

  // ------------------------------------------------------------- user actions
  async resign() {
    if (this.result) return;
    if (this.mode === 'lichess') {
      if (this.history.length < 2) await this.lichess.abort(this.lichessGameId).catch(() => this.lichess.resign(this.lichessGameId));
      else await this.lichess.resign(this.lichessGameId);
      return;
    }
    this._finish(this.userColor === 'w' ? '0-1' : '1-0', 'abbandono');
  }

  async offerDraw() {
    if (this.result) return 'none';
    if (this.mode === 'lichess') { await this.lichess.draw(this.lichessGameId, true); return 'sent'; }
    const ev = this.evalTrail.length ? this.evalTrail[this.evalTrail.length - 1] : 0;
    const ply = this.history.length;
    const accept = this.mode === 'persona' ? (ply > 30 && ev <= 40) || ev < -250 : ply > 40 && Math.abs(ev) < 60;
    if (accept) { this._finish('1/2-1/2', 'patta d’accordo'); return 'accepted'; }
    return 'declined';
  }

  answerDraw(accept) {
    if (this.mode === 'lichess') this.lichess.draw(this.lichessGameId, accept).catch((e) => this.emit('toast', e.message));
    this.drawOffer = null;
    this.emit('update');
  }

  // mismatch dialog actions
  // The user tells us which move they played: squares where the camera disagrees
  // with the resulting position are remembered as misreads.
  chooseSuggestion(m) {
    const mm = this.mismatch;
    if (!mm) return;
    if (mm.observed) {
      const g = new Chess(this.game.fen());
      g.move({ from: m.from, to: m.to, promotion: m.promotion });
      const after = placementOf(g.fen());
      const o = expand(mm.observed), e = expand(after);
      for (const sq of diffSquares(mm.observed, after)) {
        const i = (8 - +sq[1]) * 8 + 'abcdefgh'.indexOf(sq[0]);
        if (e[i] !== '.' || o[i] !== '.') this.patches[sq] = { real: e[i], readAs: o[i] };
      }
    }
    this.userMove(m);
  }
  rescan() {
    if (!this.useRobot) return;
    if (this.mismatch?.setup || this.mismatch?.robotFailed || this.mismatch?.scanFailed) {
      const resume = this._resumeAfterFix;
      if (resume) {
        this.checkBoard(placementOf(this.game.fen())).then((ok) => { if (ok) { this._resumeAfterFix = null; resume(); } });
      } else this.recheckBoard();
    } else {
      this.robot.scan().then((r) => this.onRobotClock(r.placement)).catch(() => this.emit('toast', 'Scansione non riuscita'));
    }
  }

  // -------------------------------------------------------------------- end
  _finish(result, reason, { remote = false } = {}) {
    if (this.result) return;
    this.result = result;
    this.reason = reason;
    this.turnStartedAt = null;
    const userScore = result === '1/2-1/2' ? 0.5 : (result === '1-0') === (this.userColor === 'w') ? 1 : 0;
    this.userScore = userScore;
    if (this.useRobot) {
      if (reason === 'scacco matto') this.robot.audio('checkmate').catch(() => {});
      this.robot.display(userScore === 1 ? 'HAI VINTO' : userScore === 0 ? 'HAI PERSO' : 'PATTA').catch(() => {});
    }
    this._set('over', '');
    this.emit('over', { result, reason, userScore, remote });
  }

  pgn() {
    const g = new Chess();
    if (this.initialFen && this.initialFen !== START_FEN) { g.load(this.initialFen); g.setHeader('FEN', this.initialFen); g.setHeader('SetUp', '1'); }
    for (const m of this.history) g.move(m.san);
    const d = new Date(this.startedAt || Date.now());
    g.setHeader('Event', this.mode === 'lichess' ? 'Lichess' : 'Cynus Companion');
    g.setHeader('Date', `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`);
    const you = this.playerName || 'Tu';
    g.setHeader('White', this.userColor === 'w' ? you : this.opponent.name);
    g.setHeader('Black', this.userColor === 'b' ? you : this.opponent.name);
    if (this.result) g.setHeader('Result', this.result);
    if (this.opening) g.setHeader('Opening', this.opening);
    return g.pgn();
  }

  destroy() {
    clearInterval(this.timer);
    this.aborter.abort();
    for (const u of this.unsub) u();
    this.unsub = [];
    if (this._resumeAfterFix) this._resumeAfterFix();
  }
}

export { PIECE_IT };
