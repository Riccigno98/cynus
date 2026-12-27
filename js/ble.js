// Cynus BLE transport — implements the official "Cynus BLE protocol v3.9".
// Service 0xFFF0, characteristic 0xFFF1 (Notify + Write without response).
// The protocol is line based ASCII ("UCI similar"); every command ends with '\n'.
// Notifications may arrive fragmented (small MTU) or several lines per packet,
// so incoming bytes are buffered and split on '\n'.

import { Emitter, sleep, log } from './util.js';

// Full 128-bit UUID strings: Bluefy (iOS) refuses requests that use short numeric UUIDs.
const SERVICE = '0000fff0-0000-1000-8000-00805f9b34fb';
const CHAR = '0000fff1-0000-1000-8000-00805f9b34fb';
// Bluefy often returns an empty list when filtering by name/service, so on iOS
// we list all nearby devices and verify the Cynus service after connecting.
export const IS_IOS = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const NAME_PREFIX = 'CYNUS-';
const CHUNK = 20; // safe ATT payload for the default MTU (23 - 3)

export class CynusBLE extends Emitter {
  constructor() {
    super();
    this.device = null;
    this.char = null;
    this.buffer = '';
    this.queue = Promise.resolve();
    this.connected = false;
    this.userDisconnect = false;
    this.decoder = new TextDecoder();
    this.encoder = new TextEncoder();
    this.onNotify = this.onNotify.bind(this);
    this.onGattDisconnected = this.onGattDisconnected.bind(this);
  }

  static isSupported() {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth;
  }

  // all=false: only devices that look like a Cynus (name "CYNUS-…", "CMR…" or
  // advertising service 0xFFF0). all=true: every nearby BLE device (fallback).
  async requestAndConnect({ all = IS_IOS } = {}) {
    if (!CynusBLE.isSupported()) {
      const e = new Error('WEB_BLUETOOTH_UNSUPPORTED');
      throw e;
    }
    const allOpts = { acceptAllDevices: true, optionalServices: [SERVICE] };
    const filtered = {
      filters: [{ namePrefix: NAME_PREFIX }, { namePrefix: 'CYNUS' }, { namePrefix: 'Cynus' }, { namePrefix: 'CMR' }, { services: [SERVICE] }],
      optionalServices: [SERVICE],
    };
    let device;
    try {
      device = await navigator.bluetooth.requestDevice(all ? allOpts : filtered);
    } catch (e) {
      // A refused filtered request (not a user cancel) → retry listing everything
      if (all || e.name === 'NotFoundError') throw e;
      log('ble', 'filtered request failed, retrying with all devices', e.name, e.message);
      device = await navigator.bluetooth.requestDevice(allOpts);
    }
    this.device = device;
    device.removeEventListener('gattserverdisconnected', this.onGattDisconnected);
    device.addEventListener('gattserverdisconnected', this.onGattDisconnected);
    await this.connectGatt();
    return device.name;
  }

  async connectGatt() {
    this.userDisconnect = false;
    const server = await this.device.gatt.connect();
    let service;
    try {
      service = await server.getPrimaryService(SERVICE);
    } catch (e) {
      try { this.device.gatt.disconnect(); } catch {}
      throw new Error('NOT_A_CYNUS');
    }
    const ch = await service.getCharacteristic(CHAR);
    ch.removeEventListener('characteristicvaluechanged', this.onNotify);
    ch.addEventListener('characteristicvaluechanged', this.onNotify);
    await ch.startNotifications();
    this.char = ch;
    this.buffer = '';
    this.connected = true;
    this.lastTx = Date.now();
    clearInterval(this.keepalive);
    // Keep the link (and the robot) awake: the robot sleeps after ~10 idle minutes.
    this.keepalive = setInterval(() => {
      if (this.connected && Date.now() - this.lastTx > 18000) this.send('get robot status').catch(() => {});
    }, 20000);
    log('ble', 'connected', this.device.name);
    this.emit('connected', this.device.name);
  }

  async reconnect(attempts = 5) {
    if (!this.device) return false;
    for (let i = 0; i < attempts; i++) {
      try {
        await this.connectGatt();
        return true;
      } catch (e) {
        log('ble', 'reconnect failed', i, e.message);
        await sleep(1000 * (i + 1));
      }
    }
    return false;
  }

  onGattDisconnected() {
    this.connected = false;
    clearInterval(this.keepalive);
    this.char = null;
    log('ble', 'disconnected');
    this.emit('disconnected', { user: this.userDisconnect });
    if (!this.userDisconnect) {
      // Note: per protocol, the built-in engine re-enables itself when the link
      // drops, so the controller must re-send its setup after reconnecting.
      this.reconnect().then((ok) => this.emit(ok ? 'reconnected' : 'lost'));
    }
  }

  disconnect() {
    this.userDisconnect = true;
    if (this.device && this.device.gatt.connected) this.device.gatt.disconnect();
  }

  onNotify(ev) {
    const v = ev.target.value;
    const text = this.decoder.decode(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    this.buffer += text;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r/g, '').trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) {
        log('ble', '<<', line);
        this.emit('line', line);
      }
    }
    if (this.buffer.length > 4096) this.buffer = ''; // safety
  }

  // Serialised writes. Tries the whole line first (iOS negotiates a large MTU),
  // falls back to 20-byte chunks if the stack rejects the length.
  send(cmd) {
    const line = cmd.endsWith('\n') ? cmd : cmd + '\n';
    const job = this.queue.then(() => this._write(line));
    this.queue = job.catch(() => {});
    return job;
  }

  async _write(line) {
    if (!this.char || !this.connected) throw new Error('NOT_CONNECTED');
    log('ble', '>>', line.trim());
    this.lastTx = Date.now();
    const bytes = this.encoder.encode(line);
    const write = (b) =>
      this.char.writeValueWithoutResponse ? this.char.writeValueWithoutResponse(b) : this.char.writeValue(b);
    try {
      await write(bytes);
    } catch (e) {
      if (bytes.length <= CHUNK) throw e;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        await write(bytes.slice(i, i + CHUNK));
        await sleep(15);
      }
    }
    await sleep(30); // give the robot's UART parser a breath between commands
  }
}
