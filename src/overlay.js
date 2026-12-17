// The 2D canvas above the WebGL map: planets, orbits, scale and labels.
import { GROUPS } from './groups.js';
import {
  PLANETS, mapRadius, planetElements, positionAt, propagate, solveKepler, toMap,
} from './orbits.js';

const FONT = '"Avenir Next", "Century Gothic", "URW Gothic", Futura, system-ui, sans-serif';
const GROUND = '#0b0f24';
const PLANET = '#f6ecd2';
const RAD = Math.PI / 180;
const TICKS = [0.1, 0.2, 0.5, 1, 2, 3, 5, 10, 20, 30, 50, 100, 200, 500, 1000];
const JUPITER = 4;

// Worth a label ahead of larger but lesser-known objects.
const FEATURED = `Ceres Vesta Pallas Juno Hygiea Eros Pluto Eris Sedna Haumea Makemake Quaoar Orcus
  Gonggong Varuna Ixion Arrokoth Albion Chiron Chariklo Pholus Hidalgo Hektor Achilles Agamemnon
  Patroclus Odysseus Eurybates Psyche Ida Mathilde Lutetia Gaspra Apophis Bennu Ryugu Itokawa Didymos
  Phaethon Icarus Toutatis Ganymed Hilda Sylvia Cybele Europa Davida Interamnia Dinkinesh
  Donaldjohanson`.split(/\s+/);
const FEATURED_COMETS = ['1P/', '2P/', '67P/', '109P/', 'C/1995 O1 '];

// Text set along a circle: distance from the Sun in au and direction in
// degrees, measured from Jupiter for its two trojan camps.
const REGIONS = [
  { text: 'NEAR-EARTH ASTEROIDS', group: 0, au: 1.2, angle: 125 },
  { text: 'MAIN BELT', group: 2, au: 4.1, angle: 150 },
  { text: 'GREEK CAMP', group: 4, au: 6.1, angle: 60, jupiter: true },
  { text: 'TROJAN CAMP', group: 5, au: 6.1, angle: -60, jupiter: true },
  { text: 'CENTAURS', group: 6, au: 14, angle: 35 },
  { text: 'KUIPER BELT', group: 7, au: 58, angle: 55 },
];

const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const planetSize = (index) => 1.6 + Math.log10(PLANETS[index].diameter / 1000) * 2.1;

export class Overlay {
  constructor(canvas, catalog) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.catalog = catalog;
    this.featured = [];
    this.chosen = []; // object indices that currently carry a label
    this.chosenAt = -Infinity;
    this.chosenFor = '';
    this.widths = new Map();
  }

  /** Call once the catalogue's names have loaded. */
  namesReady() {
    const byName = new Map();
    for (const [index, name] of this.catalog.names) {
      if (!byName.has(name)) byName.set(name, index);
    }
    const comets = FEATURED_COMETS.map((start) =>
      [...byName.keys()].find((name) => name.startsWith(start)));
    this.featured = [...FEATURED, ...comets]
      .map((name) => byName.get(name)).filter((index) => index !== undefined);
    this.chosenAt = -Infinity;
  }

  toScreen([x, y]) {
    const { view, width, height } = this;
    return [width / 2 + (x - view.x) * this.scale, height / 2 - (y - view.y) * this.scale];
  }

  objectOnScreen(index, days) {
    return this.toScreen(toMap(propagate(this.catalog.elements(index), days)));
  }

  inside([x, y], margin = 0) {
    return x > -margin && y > -margin && x < this.width + margin && y < this.height + margin;
  }

  draw(scene, now) {
    const { context: c, canvas } = this;
    const { view } = scene;
    this.view = view;
    this.scale = view.scale / view.ratio; // CSS pixels per map unit
    this.width = canvas.width / view.ratio;
    this.height = canvas.height / view.ratio;
    c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
    c.clearRect(0, 0, this.width, this.height);
    c.lineJoin = 'round';
    this.boxes = [];

    const planets = PLANETS.map((_, k) => planetElements(k, scene.jd));
    const spots = planets.map((el) => this.toScreen(toMap(propagate(el, 0))));

    this.drawScale();
    planets.forEach((el, k) => this.drawPlanetOrbit(el, scene.selected?.planet === k));
    if (scene.selected?.index !== undefined) this.drawSelectedOrbit(scene.selected.index);
    this.drawBodies(spots);
    this.drawRegions(scene, planets[JUPITER]);
    if (scene.labels) this.drawLabels(scene, now);
    this.drawMarkers(scene, spots);
  }

  drawScale() {
    const { context: c } = this;
    const [sx, sy] = this.toScreen([0, 0]);
    c.strokeStyle = 'rgba(163, 174, 208, 0.22)';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(0, sy); c.lineTo(this.width, sy);
    c.moveTo(sx, 0); c.lineTo(sx, this.height);
    let last = 12;
    const labels = [];
    for (const au of TICKS) {
      const r = mapRadius(au) * this.scale;
      for (const side of [-1, 1]) {
        c.moveTo(sx + side * r, sy - 4); c.lineTo(sx + side * r, sy + 4);
        c.moveTo(sx - 4, sy + side * r); c.lineTo(sx + 4, sy + side * r);
      }
      if (r - last > 34) {
        labels.push([au, r]);
        last = r;
      }
    }
    c.stroke();
    c.font = `10px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'top';
    for (const [au, r] of labels) {
      for (const side of [-1, 1]) {
        this.text(`${au.toLocaleString()} au`, sx + side * r, sy + 7, '#a3aed0');
        this.boxes.push([sx + side * r - 18, sy + 4, sx + side * r + 18, sy + 20]);
      }
    }
  }

  text(string, x, y, color) {
    const { context: c } = this;
    c.strokeStyle = GROUND;
    c.lineWidth = 3;
    c.globalAlpha = 0.75;
    c.strokeText(string, x, y);
    c.globalAlpha = 1;
    c.fillStyle = color;
    c.fillText(string, x, y);
  }

  /** A faint full orbit with a bright tail behind the planet. */
  drawPlanetOrbit(el, selected) {
    const { context: c } = this;
    const steps = Math.min(1440, Math.round(180 * Math.sqrt(Math.max(1, this.view.zoom))));
    const here = solveKepler(el.M * RAD, el.e);
    const point = (k) => this.toScreen(toMap(positionAt(el, here - (k / steps) * 2 * Math.PI)));
    const points = Array.from({ length: steps + 1 }, (_, k) => point(k));
    const stroke = (from, to, alpha, width) => {
      c.globalAlpha = alpha;
      c.lineWidth = width;
      c.beginPath();
      for (let k = from; k <= to; k++) c.lineTo(...points[k]);
      c.stroke();
    };
    c.strokeStyle = PLANET;
    stroke(0, steps, selected ? 0.6 : 0.16, 1);
    const pieces = 20;
    const length = Math.floor((steps * 0.35) / pieces);
    for (let k = 0; k < pieces; k++) {
      stroke(k * length, (k + 1) * length, 0.7 * (1 - k / pieces) ** 1.6, 1.8);
    }
    c.globalAlpha = 1;
  }

  drawSelectedOrbit(index) {
    const { context: c } = this;
    const el = this.catalog.elements(index);
    const steps = 720;
    c.strokeStyle = GROUPS[this.catalog.group(index)].color;
    c.lineWidth = 1.6;
    c.beginPath();
    for (let k = -steps; k <= steps; k++) {
      // Long thin orbits need most of their points close to the Sun.
      const t = k / steps;
      const E = Math.PI * (el.e > 0.8 ? t ** 3 : t);
      c.lineTo(...this.toScreen(toMap(positionAt(el, E))));
    }
    c.stroke();
  }

  drawBodies(spots) {
    const { context: c } = this;
    const [sx, sy] = this.toScreen([0, 0]);
    const glow = c.createRadialGradient(sx, sy, 2, sx, sy, 22);
    glow.addColorStop(0, 'rgba(246, 236, 210, 0.55)');
    glow.addColorStop(1, 'rgba(246, 236, 210, 0)');
    c.fillStyle = glow;
    c.beginPath(); c.arc(sx, sy, 22, 0, 7); c.fill();
    c.fillStyle = '#fffaf0';
    c.beginPath(); c.arc(sx, sy, 6, 0, 7); c.fill();

    c.font = `600 12px ${FONT}`;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    spots.forEach(([x, y], k) => {
      if (!this.inside([x, y], 80)) return;
      const r = planetSize(k);
      c.fillStyle = GROUND;
      c.beginPath(); c.arc(x, y, r + 2, 0, 7); c.fill();
      c.fillStyle = PLANET;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      const label = PLANETS[k].name.toUpperCase();
      const width = this.measure(label);
      const left = x + r + 6 + width > this.width ? x - r - 6 - width : x + r + 6;
      this.text(label, left, y, PLANET);
      this.boxes.push([Math.min(left, x - r) - 2, y - 9, Math.max(left + width, x + r) + 4, y + 9]);
    });
  }

  measure(text) {
    const key = this.context.font + text;
    let width = this.widths.get(key);
    if (width === undefined) {
      width = this.context.measureText(text).width;
      this.widths.set(key, width);
    }
    return width;
  }

  drawRegions(scene, jupiter) {
    const [jx, jy] = propagate(jupiter, 0);
    const jupiterAngle = Math.atan2(jy, jx) / RAD;
    const fade = Math.min(1, Math.max(0, (6 - this.view.zoom) / 2));
    if (!fade) return;
    const { context: c } = this;
    const center = this.toScreen([0, 0]);
    const taken = [];
    c.font = `600 12px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const region of REGIONS) {
      if (!(scene.groups >> region.group & 1)) continue;
      const radius = mapRadius(region.au) * this.scale;
      const angle = (region.angle + (region.jupiter ? jupiterAngle : 0)) * RAD;
      taken.push(...this.arcText(region.text, center, radius, angle, fade) ?? []);
    }
    this.boxes.push(...taken);
  }

  arcText(text, [cx, cy], radius, angle, alpha) {
    const { context: c } = this;
    const spacing = 1.5;
    const widths = [...text].map((letter) => this.measure(letter) + spacing);
    const total = widths.reduce((a, b) => a + b, 0);
    if (total > radius * 2) return;
    // Read left to right: clockwise above the Sun, anticlockwise below it.
    const turn = Math.sin(angle) >= 0 ? -1 : 1;
    let at = angle - (turn * total) / 2 / radius;
    const letters = [...text].map((letter, k) => {
      const here = at + (turn * widths[k]) / 2 / radius;
      at += (turn * widths[k]) / radius;
      return { letter, here, x: cx + Math.cos(here) * radius, y: cy - Math.sin(here) * radius };
    });
    // Fade out while a planet passes by.
    for (const { x, y } of letters) {
      for (const [left, top, right, bottom] of this.boxes) {
        const gap = Math.max(left - x, x - right, top - y, y - bottom) - 8;
        alpha = Math.min(alpha, Math.max(0, gap / 14));
      }
    }
    if (!alpha) return;
    const taken = letters.map(({ x, y }) => [x - 8, y - 8, x + 8, y + 8]);
    for (const { letter, here, x, y } of letters) {
      c.save();
      c.translate(x, y);
      c.rotate(turn < 0 ? Math.PI / 2 - here : -Math.PI / 2 - here);
      c.globalAlpha = alpha * 0.85;
      c.strokeStyle = GROUND;
      c.lineWidth = 4;
      c.strokeText(letter, 0, 0);
      c.globalAlpha = alpha;
      c.fillStyle = '#e6ebfa';
      c.fillText(letter, 0, 0);
      c.restore();
    }
    return taken;
  }

  drawLabels(scene, now) {
    const { context: c } = this;
    c.font = `11px ${FONT}`;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    if (now - this.chosenAt > 250 || scene.settled) this.chooseLabels(scene, now);
    const skip = scene.selected?.index;
    for (const index of this.chosen) {
      if (index === skip || index === scene.hover?.index) continue;
      const [x, y] = this.objectOnScreen(index, scene.days);
      this.text(this.catalog.names.get(index), x + 8, y, '#cdd6ee');
    }
  }

  /** Give labels to the most notable named objects that have room for one. */
  chooseLabels(scene, now) {
    // Keep existing labels while time runs, so that they don't flicker.
    const situation = `${this.view.zoom} ${scene.count} ${scene.groups}`;
    const keep = situation === this.chosenFor ? this.chosen : [];
    this.chosenFor = situation;
    this.chosenAt = now;
    const limit = Math.round((this.width * this.height) / 20000);
    const shown = Math.min(scene.count, this.catalog.loaded);
    const boxes = [...this.boxes];
    if (scene.selected?.index !== undefined) {
      const [x, y] = this.objectOnScreen(scene.selected.index, scene.days);
      const width = this.measure(this.catalog.title(scene.selected.index)) * 1.2;
      boxes.push([x - 10, y - 11, x + 18 + width, y + 11]);
    }
    const seen = new Set();
    this.chosen = [];
    const consider = (index) => {
      if (index >= shown || seen.has(index)) return;
      seen.add(index);
      if (!(scene.groups >> this.catalog.group(index) & 1)) return;
      const [x, y] = this.objectOnScreen(index, scene.days);
      if (!this.inside([x, y])) return;
      const box = [x - 5, y - 8, x + 14 + this.measure(this.catalog.names.get(index)), y + 8];
      if (boxes.some((other) => overlaps(box, other))) return;
      boxes.push(box);
      this.chosen.push(index);
    };
    for (const list of [keep, this.featured, this.catalog.names.keys()]) {
      for (const index of list) {
        if (this.chosen.length >= limit) return;
        if (list !== keep && list !== this.featured && index >= shown) return;
        consider(index);
      }
    }
  }

  drawMarkers(scene, spots) {
    const { context: c } = this;
    c.font = `600 12px ${FONT}`;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    const mark = (target, filled) => {
      if (!target) return;
      const planet = target.planet !== undefined;
      const [x, y] = planet ? spots[target.planet] : this.objectOnScreen(target.index, scene.days);
      const radius = planet ? planetSize(target.planet) + 5 : 8;
      if (filled && !planet) {
        c.fillStyle = GROUPS[this.catalog.group(target.index)].color;
        c.beginPath(); c.arc(x, y, 3.5, 0, 7); c.fill();
      }
      c.strokeStyle = '#ffffff';
      c.lineWidth = 1.5;
      c.beginPath(); c.arc(x, y, radius, 0, 7); c.stroke();
      if (!planet) this.text(this.catalog.title(target.index), x + radius + 5, y, '#ffffff');
    };
    mark(scene.selected, true);
    if (scene.hover && (scene.hover.index !== scene.selected?.index
      || scene.hover.planet !== scene.selected?.planet)) mark(scene.hover, false);
  }
}
