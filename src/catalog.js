// Loads the files written by tools/update_data.py and unpacks single objects.
import { GROUPS } from './groups.js';
import { campOffset } from './orbits.js';

const STRIDE = 16;
const PROVISIONAL = /^(\d{4})\s*([A-Z])([A-Z])(\d*)$/;

async function open(name) {
  const response = await fetch(`data/${name}`);
  if (!response.ok) throw new Error(`data/${name}: HTTP ${response.status}`);
  return response;
}

const logDiameter = (unit) => 10 ** (unit * 7 - 3); // km

function packDesignation(text) {
  if (/^\d+$/.test(text)) return Number(text) < 2 ** 31 ? Number(text) : null;
  const m = PROVISIONAL.exec(text);
  if (!m) return null;
  const year = m[1] - 1800;
  const cycle = Number(m[4] || 0);
  if (year < 0 || year > 255 || cycle > 2047) return null;
  const letter = (s) => s.charCodeAt(0) - 65;
  return ((1 << 31) | (year << 21) | (letter(m[2]) << 16) | (letter(m[3]) << 11) | cycle) >>> 0;
}

function unpackDesignation(code) {
  if (code < 2 ** 31) return String(code);
  const letter = (shift) => String.fromCharCode(65 + ((code >>> shift) & 31));
  return `${1800 + ((code >>> 21) & 1023)} ${letter(16)}${letter(11)}${code & 2047 || ''}`;
}

const fold = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export class Catalog {
  constructor(meta) {
    this.meta = meta;
    this.count = meta.count;
    this.loaded = 0; // objects whose orbits have arrived
    this.buffer = new ArrayBuffer(meta.count * STRIDE);
    this.f32 = new Float32Array(this.buffer);
    this.u16 = new Uint16Array(this.buffer);
    this.bytes = new Uint8Array(this.buffer);
    this.names = new Map(); // index -> name, in order of prominence
    this.designations = new Map(); // only those that don't pack into 32 bits
    this.searchable = [];
    this.codes = null;
    this.detail16 = null;
  }

  static async open() {
    return new Catalog(await (await open('meta.json')).json());
  }

  /** Stream the orbits in, calling onChunk(firstByte, endByte) as they land. */
  async loadObjects(onChunk) {
    const reader = (await open('objects.bin')).body.getReader();
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > this.bytes.length) break;
      this.bytes.set(value, at);
      at += value.length;
      this.loaded = Math.floor(at / STRIDE);
      onChunk(at - value.length, at);
    }
    if (at !== this.bytes.length) {
      throw new Error('data/objects.bin does not match data/meta.json');
    }
  }

  async loadNames() {
    const { names, designations } = await (await open('names.json')).json();
    this.names = new Map(names);
    this.designations = new Map(designations);
    this.searchable = names.map(([index, name]) => ({ index, key: fold(name) }));
  }

  async loadDetails() {
    const buffer = await (await open('details.bin')).arrayBuffer();
    if (buffer.byteLength !== this.count * 8) {
      throw new Error('data/details.bin does not match data/meta.json');
    }
    this.codes = new Uint32Array(buffer);
    this.detail16 = new Uint16Array(buffer);
  }

  group(index) {
    return this.bytes[index * STRIDE + 15];
  }

  /** Diameter in km used for drawing: measured if known, otherwise estimated. */
  drawnDiameter(index) {
    return logDiameter(this.bytes[index * STRIDE + 14] / 255);
  }

  elements(index) {
    const at = index * 8 + 2;
    const unit = (k) => this.u16[at + k] / 65535;
    const phase = unit(4) * 2 - 1; // signed square root, see phase16
    const el = {
      a: this.f32[index * 4],
      e: 1 - unit(0) ** 2,
      i: unit(1) * 180,
      node: unit(2) * 360,
      peri: unit(3) * 360,
      M: phase * Math.abs(phase) * 180,
    };
    const { camp } = GROUPS[this.group(index)];
    if (camp) el.offset = campOffset(el, camp, this.meta.epoch);
    return el;
  }

  designation(index) {
    if (this.designations.has(index)) return this.designations.get(index);
    return this.codes ? unpackDesignation(this.codes[index * 2]) : '';
  }

  /** "1 Ceres", "2024 YR4", "1P/Halley" */
  title(index) {
    const name = this.names.get(index);
    const designation = this.designation(index);
    if (!name) return designation || 'Unnamed object';
    return /^\d+$/.test(designation) ? `${designation} ${name}` : name;
  }

  brightness(index) {
    const raw = this.detail16?.[index * 4 + 2] ?? 65535;
    return raw === 65535 ? null : raw / 1000 - 10;
  }

  measuredDiameter(index) {
    const raw = this.detail16?.[index * 4 + 3] ?? 0;
    return raw ? logDiameter(raw / 65535) : null;
  }

  /** Object indices for a name or designation, best matches first. */
  search(query, limit = 8) {
    const text = fold(query.trim());
    if (!text) return [];
    const found = new Set();
    const code = this.codes ? packDesignation(text.toUpperCase()) : null;
    if (code !== null) {
      for (let k = 0; k < this.count; k++) {
        if (this.codes[k * 2] === code && !this.designations.has(k)) {
          found.add(k);
          break;
        }
      }
    }
    const ranked = [[], [], [], []];
    for (const { index, key } of this.searchable) {
      const at = key.indexOf(text);
      if (at < 0) continue;
      const wordStart = at === 0 || /[^a-z0-9]/.test(key[at - 1]);
      const rank = key === text ? 0 : at === 0 ? 1 : wordStart ? 2 : 3;
      if (ranked[rank].length < limit) ranked[rank].push(index);
    }
    for (const index of ranked.flat()) found.add(index);
    for (const [index, label] of this.designations) {
      if (found.size >= limit) break;
      if (fold(label).includes(text)) found.add(index);
    }
    return [...found].slice(0, limit);
  }
}
