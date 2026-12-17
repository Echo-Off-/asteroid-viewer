// The 2D canvas above the WebGL map: planets, orbits, scale and labels.
import { NEAR } from './camera.js';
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
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const planetSize = (index, depth) =>
  (1.6 + Math.log10(PLANETS[index].diameter / 1000) * 2.1) * clamp(1 / depth, 0.7, 1.8);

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

  /** Screen position and depth of a position in au. */
  toScreen(position) {
    return this.camera.project(toMap(position, this.view));
  }

  objectOnScreen(index, days) {
    return this.toScreen(propagate(this.catalog.elements(index), days));
  }

  inside([x, y, depth], margin = 0) {
    return depth > NEAR
      && x > -margin && y > -margin && x < this.width + margin && y < this.height + margin;
  }

  /** Add a line through screen points, broken where it passes the camera. */
  trace(points, from = 0, to = points.length - 1) {
    let drawing = false;
    for (let k = from; k <= to; k++) {
      const [x, y, depth] = points[k];
      if (depth <= NEAR) drawing = false;
      else if (drawing) this.context.lineTo(x, y);
      else {
        this.context.moveTo(x, y);
        drawing = true;
      }
    }
  }

  draw(scene, now) {
    const { context: c, canvas } = this;
    const { view, camera } = scene;
    this.view = view;
    this.camera = camera;
    this.width = camera.width;
    this.height = camera.height;
    c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
    c.clearRect(0, 0, this.width, this.height);
    c.lineJoin = 'round';
    this.boxes = [];

    const planets = PLANETS.map((_, k) => planetElements(k, scene.jd));
    const spots = planets.map((el) => this.toScreen(propagate(el, 0)));

    this.drawScale();
    planets.forEach((el, k) => this.drawPlanetOrbit(el, scene.selected?.planet === k));
    if (scene.selected?.index !== undefined) this.drawSelectedOrbit(scene.selected.index, scene.days);
    this.drawBodies(spots);
    this.drawRegions(scene, planets[JUPITER]);
    if (scene.labels) this.drawLabels(scene, now);
    this.drawMarkers(scene, spots);
  }

  /** Distance marks: a ruled cross on the flat map, rings on the plane in 3D. */
  drawScale() {
    const { context: c, camera } = this;
    const { depth, real } = this.view;
    const onPlane = (au, turn) => {
      const r = mapRadius(au, real);
      return camera.project([Math.cos(turn * 2 * Math.PI) * r, Math.sin(turn * 2 * Math.PI) * r, 0]);
    };
    c.strokeStyle = '#a3aed0';
    c.lineWidth = 1;
    if (depth < 1) {
      const [sx, sy] = camera.project([0, 0, 0]);
      c.globalAlpha = 0.22 * (1 - depth);
      c.beginPath();
      c.moveTo(0, sy); c.lineTo(this.width, sy);
      c.moveTo(sx, 0); c.lineTo(sx, this.height);
      for (const au of TICKS) {
        const r = mapRadius(au, real) * camera.scale;
        for (const side of [-1, 1]) {
          c.moveTo(sx + side * r, sy - 4); c.lineTo(sx + side * r, sy + 4);
          c.moveTo(sx - 4, sy + side * r); c.lineTo(sx + 4, sy + side * r);
        }
      }
      c.stroke();
    }
    c.font = `10px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'top';
    let last = 12;
    for (const au of TICKS) {
      const r = mapRadius(au, real) * camera.scale;
      if (r - last < 34) continue;
      last = r;
      if (depth > 0 && r < this.width * 8) {
        const steps = 120;
        c.globalAlpha = 0.16 * depth;
        c.beginPath();
        this.trace(Array.from({ length: steps + 1 }, (_, k) => onPlane(au, k / steps)));
        c.stroke();
      }
      c.globalAlpha = 1;
      for (const turn of [0, 0.5]) {
        const spot = onPlane(au, turn);
        if (!this.inside(spot)) continue;
        const [x, y] = spot;
        const box = [x - 18, y + 4, x + 18, y + 20];
        if (this.boxes.some((other) => overlaps(box, other))) continue;
        this.text(`${au.toLocaleString()} au`, x, y + 7, '#a3aed0');
        this.boxes.push(box);
      }
    }
    c.globalAlpha = 1;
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
    const point = (k) => this.toScreen(positionAt(el, here - (k / steps) * 2 * Math.PI));
    const points = Array.from({ length: steps + 1 }, (_, k) => point(k));
    const stroke = (from, to, alpha, width) => {
      c.globalAlpha = alpha;
      c.lineWidth = width;
      c.beginPath();
      this.trace(points, from, to);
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

  /** The whole orbit, fainter where it runs below the plane of Earth's orbit. */
  drawSelectedOrbit(index, days) {
    const { context: c } = this;
    const el = this.catalog.elements(index);
    const steps = 720;
    const above = [];
    const points = [];
    for (let k = -steps; k <= steps; k++) {
      // Long thin orbits need most of their points close to the Sun.
      const t = k / steps;
      const position = positionAt(el, Math.PI * (el.e > 0.8 ? t ** 3 : t));
      above.push(position[2] >= 0);
      points.push(this.toScreen(position));
    }
    const { color } = GROUPS[this.catalog.group(index)];
    let start = 0;
    for (let k = 1; k < points.length; k++) {
      if (k < points.length - 1 && above[k] === above[start]) continue;
      c.beginPath();
      this.trace(points, start, k);
      c.globalAlpha = 0.7; // a dark edge, to stand out from its own belt
      c.strokeStyle = GROUND;
      c.lineWidth = 5;
      c.stroke();
      c.globalAlpha = above[start] ? 1 : 1 - 0.55 * this.view.depth;
      c.strokeStyle = color;
      c.lineWidth = 1.8;
      c.stroke();
      start = k;
    }
    c.globalAlpha = 1;
    if (this.view.depth > 0) this.drawStem(toMap(propagate(el, days), this.view));
  }

  /** A line straight up or down to the plane, to show an object's height. */
  drawStem([x, y, z]) {
    const { context: c, camera } = this;
    const foot = camera.project([x, y, 0]);
    c.strokeStyle = '#ffffff';
    c.globalAlpha = 0.7 * this.view.depth;
    c.lineWidth = 1;
    c.setLineDash([3, 3]);
    c.beginPath();
    this.trace([camera.project([x, y, z]), foot]);
    c.stroke();
    c.setLineDash([]);
    if (foot[2] > NEAR) {
      c.beginPath(); c.arc(foot[0], foot[1], 2.5, 0, 7); c.stroke();
    }
    c.globalAlpha = 1;
  }

  drawBodies(spots) {
    const { context: c } = this;
    const sun = this.camera.project([0, 0, 0]);
    const drawSun = () => {
      const [x, y] = sun;
      const glow = c.createRadialGradient(x, y, 2, x, y, 22);
      glow.addColorStop(0, 'rgba(246, 236, 210, 0.55)');
      glow.addColorStop(1, 'rgba(246, 236, 210, 0)');
      c.fillStyle = glow;
      c.beginPath(); c.arc(x, y, 22, 0, 7); c.fill();
      c.fillStyle = '#fffaf0';
      c.beginPath(); c.arc(x, y, 6, 0, 7); c.fill();
    };

    c.font = `600 12px ${FONT}`;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    // Farthest first, so nearer ones cover them.
    const order = [...spots.keys()].sort((a, b) => spots[b][2] - spots[a][2]);
    let sunDrawn = !this.inside(sun, 30);
    for (const k of order) {
      const [x, y, depth] = spots[k];
      if (!sunDrawn && depth < sun[2]) {
        drawSun();
        sunDrawn = true;
      }
      if (!this.inside(spots[k], 80)) continue;
      const r = planetSize(k, depth);
      c.fillStyle = GROUND;
      c.beginPath(); c.arc(x, y, r + 2, 0, 7); c.fill();
      c.fillStyle = PLANET;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      this.boxes.push([x - r - 2, y - r - 2, x + r + 2, y + r + 2]);
    }
    if (!sunDrawn) drawSun();

    // Nearest first. A name goes wherever there is room beside its planet.
    const names = [];
    for (const k of order.reverse()) {
      const [x, y, depth] = spots[k];
      if (!this.inside(spots[k], 80)) continue;
      const label = PLANETS[k].name.toUpperCase();
      const width = this.measure(label);
      const gap = planetSize(k, depth) + 6;
      const places = [[x + gap, y], [x - gap - width, y],
        [x - width / 2, y - gap - 6], [x - width / 2, y + gap + 6]];
      const boxes = places.map(([left, middle]) => [left - 3, middle - 9, left + width + 3, middle + 9]);
      const free = boxes.findIndex((box) =>
        box[0] > 0 && box[2] < this.width && !names.some((other) => overlaps(box, other)));
      if (free < 0) continue;
      names.push(boxes[free]);
      this.text(label, ...places[free], PLANET);
    }
    this.boxes.push(...names);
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
    const { context: c, camera } = this;
    const taken = [];
    c.font = `600 12px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const region of REGIONS) {
      if (!(scene.groups >> region.group & 1)) continue;
      const radius = mapRadius(region.au, this.view.real);
      const size = (radius * camera.scale * 2) / Math.min(this.width, this.height);
      const angle = (region.angle + (region.jupiter ? jupiterAngle : 0)) * RAD;
      taken.push(...this.arcText(region.text, radius, angle, clamp(4 - size, 0, 1)) ?? []);
    }
    this.boxes.push(...taken);
  }

  /** Text along a circle on the plane, however the plane is tilted. */
  arcText(text, radius, angle, alpha) {
    const { context: c, camera } = this;
    if (!alpha) return null;
    const spacing = 1.5;
    const widths = [...text].map((letter) => this.measure(letter) + spacing);
    const total = widths.reduce((a, b) => a + b, 0);

    // Measure the arc on screen, running clockwise as seen from the north.
    const half = 40;
    const points = Array.from({ length: half * 2 + 1 }, (_, k) => {
      const at = angle - ((k - half) / half) * 1.1;
      return camera.project([Math.cos(at) * radius, Math.sin(at) * radius, 0]);
    });
    if (!this.inside(points[half], 100) || points.some((p) => p[2] <= NEAR)) return null;
    if (points[half + 1][0] < points[half - 1][0]) points.reverse(); // read left to right
    const lengths = [0];
    for (let k = 1; k < points.length; k++) {
      lengths.push(lengths[k - 1]
        + Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]));
    }
    let at = lengths[half] - total / 2;
    if (at < 0 || at + total > lengths.at(-1)) return null;
    let segment = 1;
    const letters = [...text].map((letter, k) => {
      const middle = at + widths[k] / 2;
      at += widths[k];
      while (lengths[segment] < middle) segment++;
      const [x0, y0] = points[segment - 1];
      const [x1, y1] = points[segment];
      const t = (middle - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1]);
      return {
        letter, x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, turn: Math.atan2(y1 - y0, x1 - x0),
      };
    });

    // Fade out while a planet passes by.
    for (const { x, y } of letters) {
      for (const [left, top, right, bottom] of this.boxes) {
        const gap = Math.max(left - x, x - right, top - y, y - bottom) - 8;
        alpha = Math.min(alpha, Math.max(0, gap / 14));
      }
    }
    if (!alpha) return null;
    for (const { letter, x, y, turn } of letters) {
      c.save();
      c.translate(x, y);
      c.rotate(turn);
      c.globalAlpha = alpha * 0.85;
      c.strokeStyle = GROUND;
      c.lineWidth = 4;
      c.strokeText(letter, 0, 0);
      c.globalAlpha = alpha;
      c.fillStyle = '#e6ebfa';
      c.fillText(letter, 0, 0);
      c.restore();
    }
    return letters.map(({ x, y }) => [x - 8, y - 8, x + 8, y + 8]);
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
      const [x, y, depth] = this.objectOnScreen(index, scene.days);
      if (depth > NEAR) this.text(this.catalog.names.get(index), x + 8, y, '#cdd6ee');
    }
  }

  /** Give labels to the most notable named objects that have room for one. */
  chooseLabels(scene, now) {
    // Keep existing labels while time runs, so that they don't flicker.
    const situation = `${this.view.zoom} ${scene.count} ${scene.groups}`;
    const keep = situation === this.chosenFor ? this.chosen : [];
    this.chosenFor = situation;
    this.chosenAt = now;
    const limit = Math.round(((this.width * this.height) / 20000) * (1 - 0.3 * this.view.depth));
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
      const spot = this.objectOnScreen(index, scene.days);
      if (!this.inside(spot)) return;
      const [x, y] = spot;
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
      const [x, y, depth] = planet
        ? spots[target.planet] : this.objectOnScreen(target.index, scene.days);
      if (depth <= NEAR) return;
      const radius = planet ? planetSize(target.planet, depth) + 5 : 8;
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
