// Lichess Board API client (official API for physical boards).
// Auth: OAuth2 PKCE with an unregistered public client (allowed by Lichess) or a
// personal token with scopes board:play + challenge:write.
import { Emitter, log } from './util.js';

const HOST = 'https://lichess.org';
const CLIENT_ID = 'cynus-robot-companion';
const SCOPES = 'board:play challenge:write';
// token is stored per player profile
const LS_TOKEN = () => `lichess.token:${localStorage.getItem('activeProfile') || 'default'}`;
const LS_PKCE = 'lichess.pkce';

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const redirectUri = () => location.origin + location.pathname;

export class Lichess extends Emitter {
  constructor() {
    super();
    this.token = localStorage.getItem(LS_TOKEN()) || null;
    this.account = null;
    this.eventAbort = null;
  }
  get loggedIn() { return !!this.token; }

  // Called when the active player profile changes.
  reloadProfile() {
    this.stopEvents();
    this.account = null;
    this.token = localStorage.getItem(LS_TOKEN()) || null;
    this.emit('auth', !!this.token);
  }

  async login() {
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const state = b64url(crypto.getRandomValues(new Uint8Array(12)));
    localStorage.setItem(LS_PKCE, JSON.stringify({ verifier, state }));
    const u = new URL(HOST + '/oauth');
    u.search = new URLSearchParams({
      response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirectUri(),
      code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES, state,
    });
    location.href = u.toString();
  }

  // Call at startup: completes the OAuth redirect if present.
  async handleRedirect() {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return false;
    const saved = JSON.parse(localStorage.getItem(LS_PKCE) || 'null');
    history.replaceState(null, '', redirectUri() + location.hash);
    if (q.has('error')) throw new Error(q.get('error_description') || q.get('error'));
    if (!saved || saved.state !== q.get('state')) throw new Error('Stato OAuth non valido, riprova.');
    const res = await fetch(HOST + '/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code: q.get('code'), code_verifier: saved.verifier,
        redirect_uri: redirectUri(), client_id: CLIENT_ID,
      }),
    });
    localStorage.removeItem(LS_PKCE);
    if (!res.ok) throw new Error('Login Lichess fallito (' + res.status + ')');
    const j = await res.json();
    this.setToken(j.access_token);
    return true;
  }

  setToken(t) {
    this.token = t;
    if (t) localStorage.setItem(LS_TOKEN(), t); else localStorage.removeItem(LS_TOKEN());
    this.emit('auth', !!t);
  }

  async logout() {
    if (this.token) await fetch(HOST + '/api/token', { method: 'DELETE', headers: this.h() }).catch(() => {});
    this.stopEvents();
    this.account = null;
    this.setToken(null);
  }

  h(extra = {}) { return { Authorization: 'Bearer ' + this.token, ...extra }; }

  async api(path, { method = 'GET', form = null } = {}) {
    const res = await fetch(HOST + path, {
      method,
      headers: this.h(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      body: form ? new URLSearchParams(form) : undefined,
    });
    if (res.status === 401) { this.setToken(null); throw new Error('Sessione Lichess scaduta: accedi di nuovo.'); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!res.ok) {
      const msg = data?.error ? (typeof data.error === 'string' ? data.error : JSON.stringify(data.error)) : `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  async getAccount() {
    this.account = await this.api('/api/account');
    return this.account;
  }

  // NDJSON streaming; resolves when the stream ends.
  async stream(path, onObj, { signal, method = 'GET', form = null } = {}) {
    const res = await fetch(HOST + path, {
      method, signal,
      headers: this.h(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      body: form ? new URLSearchParams(form) : undefined,
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { const j = await res.json(); msg = typeof j.error === 'string' ? j.error : JSON.stringify(j.error || j); } catch {}
      throw new Error(msg);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try { onObj(JSON.parse(line)); } catch (e) { log('lichess', 'bad line', line); }
      }
    }
  }

  // Incoming events (gameStart, gameFinish, challenge…) with auto-reconnect.
  startEvents() {
    if (this.eventAbort) return;
    const ctrl = new AbortController();
    this.eventAbort = ctrl;
    const run = async () => {
      while (!ctrl.signal.aborted) {
        try {
          await this.stream('/api/stream/event', (e) => { log('lichess', 'event', e.type); this.emit('event', e); }, { signal: ctrl.signal });
        } catch (e) {
          if (ctrl.signal.aborted) return;
          log('lichess', 'event stream error', e.message);
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
    };
    run();
  }
  stopEvents() { this.eventAbort?.abort(); this.eventAbort = null; }

  // Board API seek: stays open until paired. Rapid/classical only.
  seek({ minutes, increment, rated, color = 'random' }, signal) {
    return this.stream('/api/board/seek', () => {}, {
      method: 'POST', signal,
      form: { time: String(minutes), increment: String(increment), rated: String(!!rated), color, variant: 'standard' },
    });
  }

  challengeAI({ level, minutes, increment, color = 'random' }) {
    const form = { level: String(level), color, variant: 'standard' };
    if (minutes) { form['clock.limit'] = String(minutes * 60); form['clock.increment'] = String(increment); }
    return this.api('/api/challenge/ai', { method: 'POST', form });
  }

  challengeUser(username, { minutes, increment, rated = false, color = 'random' }) {
    const form = { rated: String(!!rated), color, variant: 'standard' };
    if (minutes) { form['clock.limit'] = String(minutes * 60); form['clock.increment'] = String(increment); }
    return this.api(`/api/challenge/${encodeURIComponent(username)}`, { method: 'POST', form });
  }
  cancelChallenge(id) { return this.api(`/api/challenge/${id}/cancel`, { method: 'POST' }).catch(() => {}); }

  ongoing() { return this.api('/api/account/playing'); }

  streamGame(id, onObj, signal) { return this.stream(`/api/board/game/stream/${id}`, onObj, { signal }); }
  move(id, uci) { return this.api(`/api/board/game/${id}/move/${uci}`, { method: 'POST' }); }
  resign(id) { return this.api(`/api/board/game/${id}/resign`, { method: 'POST' }); }
  abort(id) { return this.api(`/api/board/game/${id}/abort`, { method: 'POST' }); }
  draw(id, accept = true) { return this.api(`/api/board/game/${id}/draw/${accept ? 'yes' : 'no'}`, { method: 'POST' }); }
}

export const HUMANLIKE_BOTS = [
  { id: 'maia1', label: 'Maia 1100', desc: 'Rete neurale addestrata su milioni di partite umane (~1100).' },
  { id: 'maia5', label: 'Maia 1500', desc: 'Gioca come un umano di circa 1500.' },
  { id: 'maia9', label: 'Maia 1900', desc: 'Gioca come un umano di circa 1900.' },
];
