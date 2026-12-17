import { NEAR, makeCamera } from './camera.js';
import { Catalog } from './catalog.js';
import { GROUPS } from './groups.js';
import { Overlay } from './overlay.js';
import { Renderer } from './renderer.js';
import {
  EDGE, KM_PER_AU, PLANETS, dateToJd, jdToDate, mapRadius, periodYears, planetElements,
  planetPosition, propagate, toMap,
} from './orbits.js';

const $ = (id) => document.getElementById(id);
const canvas = $('map');
const overlayCanvas = $('overlay');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const FIRST_DAY = dateToJd(new Date(Date.UTC(1800, 0, 1)));
const LAST_DAY = dateToJd(new Date(Date.UTC(2100, 0, 1)));
const EARTH = 2;
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 300;
const MAX_ZOOM_REAL = 2000; // true distances leave the inner planets tiny
const TILT = 1.08; // radians, where the 3D view starts
const TURN_SPEED = 0.006; // radians per pixel dragged
const MIN_SHOWN = 1000;
const DEFAULT_SHOWN = 30000;
// How well things are placed, by years from the orbits' date.
const DRIFT_NOTES = [
  [50, 'This far from today, asteroids are only roughly placed. Planets are accurate.'],
  [10, 'Asteroids are typically a few degrees out here. Planets are accurate.'],
];
const BAR_HEIGHT = 68;

const state = {
  jd: dateToJd(new Date()),
  playing: !calm,
  speed: Number($('speed').value),
  count: DEFAULT_SHOWN,
  groups: (1 << GROUPS.length) - 1,
  trails: true,
  selected: null, // { index } or { planet }
  hover: null,
  follow: false,
  solid: false, // 3D rather than the flat map
  real: false, // true rather than compressed distances
  // What is on screen now; depth and real run from 0 to 1 while it changes.
  view: { x: 0, y: 0, z: 0, zoom: 1, yaw: 0, pitch: 0, depth: 0, real: 0, ratio: 1 },
};

let catalog;
let renderer;
let overlay;
let frameRequest = 0;
let lastFrame = 0;
let lastFacts = 0;
let flight = null; // a move of the focus and zoom, which any drag interrupts
let morph = null; // a change between 2D and 3D or between scales, which runs to the end
let pointer = null; // last mouse position, waiting to be hit-tested
let settle = 0;
let settled = false;

// ---------------------------------------------------------------- view

const fit = () => {
  const { clientWidth: w, clientHeight: h } = canvas;
  return (Math.min(w, h - BAR_HEIGHT) / 2) * 0.96;
};
const camera = () => makeCamera(
  state.view, canvas.clientWidth, canvas.clientHeight,
  (canvas.clientHeight - BAR_HEIGHT) / 2, fit());

// The whole system, or with true distances everything out to Jupiter.
const homeZoom = () => (state.real ? EDGE / 6.4 : 1) * (state.solid ? 1.2 : 1);

function resize() {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  for (const target of [canvas, overlayCanvas]) {
    target.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    target.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  }
  state.view.ratio = ratio;
  invalidate();
}

function moveFocus([dx, dy, dz]) {
  const { view } = state;
  view.x += dx;
  view.y += dy;
  view.z += dz;
  const limit = 2 + 60 * view.real;
  const shrink = Math.min(1, limit / Math.hypot(view.x, view.y, view.z));
  view.x *= shrink;
  view.y *= shrink;
  view.z *= shrink;
}

function zoomAt(factor, x, y) {
  const { view } = state;
  const { center, step } = camera();
  flight = null;
  const limit = state.real ? MAX_ZOOM_REAL : MAX_ZOOM;
  const zoom = Math.min(limit, Math.max(MIN_ZOOM, view.zoom * factor));
  if (!state.follow && x !== undefined) {
    const share = 1 - view.zoom / zoom;
    moveFocus(step((x - center[0]) * share, (y - center[1]) * share));
  }
  view.zoom = zoom;
  invalidate();
}

function pan(dx, dy) {
  flight = null;
  setFollow(false);
  moveFocus(camera().step(-dx, -dy));
  invalidate();
}

function turn(dx, dy) {
  if (morph) return;
  state.view.yaw += dx * TURN_SPEED;
  state.view.pitch = Math.min(Math.PI, Math.max(0, state.view.pitch - dy * TURN_SPEED));
  invalidate();
}

/** Animate parts of the view. Returns a function that steps it and reports the end. */
function animate(target, time) {
  const from = { ...state.view };
  const start = performance.now();
  return (now) => {
    const t = calm ? 1 : Math.min(1, Math.max(0, (now - start) / time));
    const ease = t * t * (3 - 2 * t);
    for (const [key, to] of Object.entries(target())) {
      state.view[key] = key === 'zoom'
        ? from.zoom * (to / from.zoom) ** ease : from[key] + (to - from[key]) * ease;
    }
    return t === 1;
  };
}

function flyTo(target) {
  flight = animate(target, 700);
  invalidate();
}

const focusOn = (target) => {
  const [x, y, z] = toMap(positionOf(target), state.view);
  return { x, y, z };
};

function morphTo(target) {
  // Turn back the short way round, not through every lap the view has made.
  state.view.yaw = Math.atan2(Math.sin(state.view.yaw), Math.cos(state.view.yaw));
  morph = animate(() => target, 900);
  invalidate();
}

/** The selected object, if the view is centred on it. */
function centred() {
  if (!state.selected) return null;
  const { project, center } = camera();
  const [x, y] = project(toMap(positionOf(state.selected), state.view));
  return Math.hypot(x - center[0], y - center[1]) < 40 ? state.selected : null;
}

const restingAngle = () => ({ yaw: state.solid ? 0.35 : 0, pitch: state.solid ? TILT : 0 });

function setSolid(solid) {
  state.solid = solid;
  $('flat').setAttribute('aria-pressed', !solid);
  $('solid').setAttribute('aria-pressed', solid);
  history.replaceState(null, '', solid ? '#3d' : location.pathname + location.search);
  const subject = centred();
  const { x, y, zoom } = state.view;
  // Seen whole, keep it whole: each view has its own best size.
  const whole = Math.hypot(x, y) < 0.01 && Math.abs(zoom / homeZoom() - 1) < 0.25;
  flyTo(() => ({ ...(subject ? focusOn(subject) : { x, y, z: 0 }), zoom: whole ? homeZoom() : zoom }));
  morphTo({ ...restingAngle(), depth: solid ? 1 : 0, real: state.real ? 1 : 0 });
  showHint(solid);
}

function setReal(real) {
  state.real = real;
  const subject = centred();
  let zoom = homeZoom();
  if (subject) {
    // Keep the object the same distance from the Sun on screen.
    const distance = Math.hypot(...positionOf(subject));
    const ratio = mapRadius(distance, real ? 0 : 1) / mapRadius(distance, real ? 1 : 0);
    zoom = Math.min(real ? MAX_ZOOM_REAL : MAX_ZOOM, Math.max(MIN_ZOOM, state.view.zoom * ratio));
  }
  flyTo(() => ({ ...(subject ? focusOn(subject) : { x: 0, y: 0, z: 0 }), zoom }));
  const { yaw, pitch } = state.view;
  morphTo({ ...(morph ? restingAngle() : { yaw, pitch }), depth: state.solid ? 1 : 0, real: real ? 1 : 0 });
}

function goHome() {
  setFollow(false);
  flyTo(() => ({ x: 0, y: 0, z: 0, zoom: homeZoom() }));
  morphTo({ ...restingAngle(), depth: state.solid ? 1 : 0, real: state.real ? 1 : 0 });
}

let hintTimer = 0;
function showHint(show) {
  clearTimeout(hintTimer);
  $('hint').hidden = !show;
  if (show) hintTimer = setTimeout(() => showHint(false), 7000);
}

// ---------------------------------------------------------------- frame

function invalidate() {
  if (!frameRequest && renderer) frameRequest = requestAnimationFrame(frame);
}

const days = () => state.jd - catalog.meta.epoch;

const positionOf = (target) => (target.planet !== undefined
  ? planetPosition(target.planet, state.jd)
  : propagate(catalog.elements(target.index), days()));

function scene() {
  return { ...state, days: days(), camera: camera(), labels: true, settled };
}

function frame(now) {
  frameRequest = 0;
  const elapsed = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  if (state.playing) {
    state.jd = Math.min(LAST_DAY, state.jd + elapsed * state.speed);
    if (state.jd === LAST_DAY) setPlaying(false);
    showDate();
  }
  // The morph goes first: where things are on the map depends on it.
  if (morph?.(now)) morph = null;
  if (flight) {
    if (flight(now)) flight = null;
  } else if (state.follow && state.selected) {
    Object.assign(state.view, focusOn(state.selected));
  }

  if (pointer) {
    state.hover = hitTest(pointer.x, pointer.y);
    canvas.classList.toggle('over', Boolean(state.hover));
    if (!state.playing) pointer = null;
  }
  const current = scene();
  renderer.draw(current);
  overlay.draw(current, now);
  if (state.selected && now - lastFacts > 120) showFacts(now);

  if (state.playing || flight || morph) {
    invalidate();
  } else if (!settled) {
    // Labels update at intervals; make sure the last frame has the right ones.
    clearTimeout(settle);
    settle = setTimeout(() => {
      settled = true;
      if (state.selected) showFacts(performance.now());
      invalidate();
    }, 120);
  }
  settled = false;
}

function hitTest(x, y) {
  const current = scene();
  let best = null;
  let bestDistance = 12;
  PLANETS.forEach((_, planet) => {
    const [px, py, depth] = current.camera.project(
      toMap(planetPosition(planet, state.jd), state.view));
    const distance = Math.hypot(px - x, py - y);
    if (depth > NEAR && distance < bestDistance) {
      bestDistance = distance;
      best = { planet };
    }
  });
  if (best) return best;
  const index = renderer.pick(current, x, y);
  return index < 0 ? null : { index };
}

// ---------------------------------------------------------------- time

const isoDate = (jd) => jdToDate(jd).toISOString().slice(0, 10);

function showDate() {
  const text = isoDate(state.jd);
  if (document.activeElement !== $('date') && $('date').value !== text) $('date').value = text;
  $('timeline').value = state.jd;
  $('timeline').setAttribute('aria-valuetext', text);
  const years = catalog ? Math.abs(days()) / 365.25 : 0;
  const note = DRIFT_NOTES.find(([from]) => years >= from)?.[1] ?? '';
  if ($('drift').textContent !== note) $('drift').textContent = note;
  $('drift').hidden = !note;
}

function setPlaying(playing) {
  if (playing && state.jd >= LAST_DAY) state.jd = FIRST_DAY;
  state.playing = playing;
  $('play').textContent = playing ? 'Pause' : 'Play';
  invalidate();
}

function setDate(jd) {
  state.jd = Math.min(LAST_DAY, Math.max(FIRST_DAY, jd));
  showDate();
  invalidate();
}

// ---------------------------------------------------------------- selection

function setFollow(follow) {
  state.follow = follow && Boolean(state.selected);
  $('follow').setAttribute('aria-pressed', state.follow);
}

function select(target) {
  setFollow(false);
  state.selected = target;
  $('details').hidden = !target;
  if (target) showFacts(performance.now());
  invalidate();
}

const round = (value, digits = 3) =>
  Number(value.toPrecision(digits)).toLocaleString('en', { maximumSignificantDigits: digits });

function formatKm(km) {
  return km < 1 ? `${round(km * 1000)} m` : `${round(km, km < 1000 ? 3 : 4)} km`;
}

const formatPeriod = (years) => (years < 2 ? `${round(years * 365.25)} days` : `${round(years)} years`);

function formatDistance(au) {
  const km = au * KM_PER_AU;
  return `${au.toFixed(au < 10 ? 2 : 1)} au (${km < 1e9 ? `${round(km / 1e6)}M` : `${round(km / 1e9)}B`} km)`;
}

function showFacts(now) {
  lastFacts = now;
  const target = state.selected;
  const planet = target.planet !== undefined;
  const el = planet ? planetElements(target.planet, state.jd) : catalog.elements(target.index);
  const group = planet ? null : GROUPS[catalog.group(target.index)];
  const facts = [];
  if (planet) {
    facts.push(['Diameter', formatKm(PLANETS[target.planet].diameter)]);
  } else {
    const measured = catalog.measuredDiameter(target.index);
    const brightness = catalog.brightness(target.index);
    if (measured) facts.push(['Diameter', formatKm(measured)]);
    else if (brightness !== null) {
      facts.push(['Diameter (est.)', formatKm(Number(catalog.drawnDiameter(target.index).toPrecision(1)))]);
    } else if (catalog.codes) facts.push(['Diameter', 'Unknown']);
    if (brightness !== null) facts.push(['Magnitude (H)', brightness.toFixed(2)]);
  }
  const here = positionOf(target);
  facts.push(['Orbit', formatPeriod(periodYears(el.a))]);
  facts.push(['From the Sun', formatDistance(Math.hypot(...here))]);
  if (target.planet !== EARTH) {
    const earth = planetPosition(EARTH, state.jd);
    facts.push(['From Earth', formatDistance(Math.hypot(...here.map((v, k) => v - earth[k])))]);
  }
  facts.push(['Closest to Sun', `${round(el.a * (1 - el.e))} au`]);
  facts.push(['Farthest', `${round(el.a * (1 + el.e))} au`]);
  if (target.planet !== EARTH) {
    const height = Math.abs(here[2]);
    facts.push([here[2] < 0 ? 'Below plane' : 'Above plane', `${height.toFixed(2)} au`]);
  }
  facts.push(['Tilt', `${Math.abs(el.i).toFixed(1)}°`]);

  $('name').textContent = planet ? PLANETS[target.planet].name : catalog.title(target.index);
  $('type').replaceChildren(
    ...(group ? [dot(group.color)] : []), group ? group.singular : 'Planet');
  const list = $('facts');
  while (list.children.length > facts.length * 2) list.lastChild.remove();
  facts.forEach(([label, value], k) => {
    const term = list.children[k * 2] ?? list.appendChild(document.createElement('dt'));
    const text = list.children[k * 2 + 1] ?? list.appendChild(document.createElement('dd'));
    if (term.textContent !== label) term.textContent = label;
    if (text.textContent !== value) text.textContent = value;
  });
  const designation = planet ? '' : catalog.designation(target.index);
  $('source').hidden = !designation;
  $('source').href = `https://ssd.jpl.nasa.gov/tools/sbdb_lookup.html#/?sstr=${encodeURIComponent(designation)}`;
}

function dot(color) {
  const element = document.createElement('span');
  element.className = 'dot';
  element.style.setProperty('--color', color);
  return element;
}

function goTo(target) {
  select(target);
  const zoom = Math.max(state.view.zoom, homeZoom() * 4);
  flyTo(() => ({ ...focusOn(target), zoom }));
}

// ---------------------------------------------------------------- controls

function setUpSearch() {
  const input = $('query');
  const list = $('results');
  let matches = [];
  let active = 0;

  const close = () => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const highlight = (index) => {
    active = index;
    [...list.children].forEach((item, k) => item.setAttribute('aria-selected', k === active));
    if (matches.length) input.setAttribute('aria-activedescendant', `result-${active}`);
  };
  const choose = (index) => {
    if (!matches[index]) return;
    input.value = '';
    input.blur();
    close();
    goTo(matches[index]);
  };
  const update = () => {
    const query = input.value.trim();
    if (!query) return close();
    matches = PLANETS.flatMap(({ name }, planet) =>
      (name.toLowerCase().startsWith(query.toLowerCase()) ? [{ planet }] : []));
    matches.push(...catalog.search(query).filter((k) => k < catalog.loaded).map((index) => ({ index })));
    matches = matches.slice(0, 8);
    list.replaceChildren(...matches.map((target, k) => {
      const item = document.createElement('li');
      const planet = target.planet !== undefined;
      const group = planet ? null : GROUPS[catalog.group(target.index)];
      const type = document.createElement('small');
      type.textContent = planet ? 'Planet' : group.label;
      item.id = `result-${k}`;
      item.setAttribute('role', 'option');
      item.append(dot(planet ? '#f6ecd2' : group.color),
        planet ? PLANETS[target.planet].name : catalog.title(target.index), type);
      item.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        choose(k);
      });
      item.addEventListener('pointermove', () => highlight(k));
      return item;
    }));
    if (!matches.length) {
      const none = document.createElement('li');
      none.className = 'none';
      none.textContent = catalog.codes && catalog.loaded === catalog.count
        ? 'No match. Try a name, a number or a designation like 2024 YR4.'
        : 'No match yet. The catalogue is still loading.';
      list.append(none);
    }
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    highlight(0);
    if (!matches.length) input.removeAttribute('aria-activedescendant');
  };
  input.addEventListener('input', update);
  input.addEventListener('focus', update);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && matches.length) {
      event.preventDefault();
      highlight((active + step + matches.length) % matches.length);
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      input.value = '';
      input.blur();
    }
  });
  $('search').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!list.hidden) choose(active);
  });
}

function setUpLegend() {
  GROUPS.forEach((group, k) => {
    const label = document.createElement('label');
    label.className = 'check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    box.addEventListener('change', () => {
      state.groups ^= 1 << k;
      state.hover = null;
      invalidate();
    });
    const total = document.createElement('span');
    total.className = 'total';
    total.textContent = catalog.meta.groups[group.key].toLocaleString('en');
    label.append(box, dot(group.color), group.label, total);
    $('groups').append(label);
  });

  // The slider is logarithmic, from a thousand objects to all of them.
  const span = Math.log(catalog.count / MIN_SHOWN);
  const show = () => {
    $('shown').textContent = state.count === catalog.count
      ? `all ${catalog.count.toLocaleString('en')}` : state.count.toLocaleString('en');
    $('density').setAttribute('aria-valuetext', $('shown').textContent);
  };
  state.count = Math.min(state.count, catalog.count);
  $('density').value = Math.log(state.count / MIN_SHOWN) / span;
  $('density').addEventListener('input', () => {
    const value = Number($('density').value);
    const exact = MIN_SHOWN * Math.exp(value * span);
    state.count = value === 1 ? catalog.count : Number(exact.toPrecision(2));
    show();
    invalidate();
  });
  show();
  state.trails = $('trails').checked;
  $('trails').addEventListener('change', () => {
    state.trails = $('trails').checked;
    invalidate();
  });
  $('real').checked = false;
  $('real').addEventListener('change', () => setReal($('real').checked));
  if (innerWidth <= 760) $('legend').open = false;
}

function setUpTime() {
  $('timeline').min = Math.ceil(FIRST_DAY);
  $('timeline').max = Math.floor(LAST_DAY);
  $('timeline').addEventListener('input', () => setDate(Number($('timeline').value)));
  $('date').addEventListener('change', () => {
    const date = $('date').valueAsDate;
    if (date && date.getUTCFullYear() > 1000) setDate(dateToJd(date));
  });
  $('date').addEventListener('blur', showDate);
  $('play').addEventListener('click', () => setPlaying(!state.playing));
  $('earliest').addEventListener('click', () => setDate(FIRST_DAY));
  $('today').addEventListener('click', () => setDate(dateToJd(new Date())));
  $('speed').addEventListener('change', () => { state.speed = Number($('speed').value); });
  state.speed = Number($('speed').value);
}

function setUpMap() {
  const pointers = new Map();
  let travelled = 0;
  let pinch = 0;
  let sliding = false; // right button or Shift moves the 3D view instead of turning it

  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { gap: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const release = (event) => {
    if (!pointers.delete(event.pointerId)) return false;
    canvas.classList.toggle('dragging', pointers.size > 0);
    return pointers.size === 0;
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && !(event.button === 2 && state.solid)) return;
    sliding = event.button === 2 || event.shiftKey;
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) travelled = 0;
    if (pointers.size === 2) {
      pinch = spread().gap;
      travelled = Infinity;
    }
  });
  canvas.addEventListener('pointermove', (event) => {
    const last = pointers.get(event.pointerId);
    if (!last) {
      if (event.pointerType === 'mouse') {
        pointer = { x: event.clientX, y: event.clientY };
        invalidate();
      }
      return;
    }
    const dx = event.clientX - last.x;
    const dy = event.clientY - last.y;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    travelled += Math.hypot(dx, dy);
    if (travelled < 5) return;
    showHint(false);
    canvas.classList.add('dragging');
    pointer = null;
    state.hover = null;
    if (state.solid && pointers.size === 1 && !sliding) turn(dx, dy);
    else pan(dx / pointers.size, dy / pointers.size);
    if (pointers.size === 2) {
      const { gap, x, y } = spread();
      if (pinch > 0 && gap > 0) zoomAt(gap / pinch, x, y);
      pinch = gap;
    }
  });
  canvas.addEventListener('pointerup', (event) => {
    if (release(event) && travelled < 5 && event.button === 0) select(hitTest(event.clientX, event.clientY));
  });
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('contextmenu', (event) => {
    if (state.solid) event.preventDefault();
  });
  canvas.addEventListener('pointerleave', () => {
    pointer = null;
    state.hover = null;
    invalidate();
  });
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    const lines = event.deltaMode === 1 ? 30 : event.deltaMode === 2 ? 300 : 1;
    const delta = Math.max(-240, Math.min(240, event.deltaY * lines));
    zoomAt(Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002)), event.clientX, event.clientY);
  }, { passive: false });
  canvas.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const steps = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
    if (steps[event.key]) {
      const [dx, dy] = steps[event.key];
      if (state.solid && !event.shiftKey) turn(dx / 4, dy / 4);
      else pan(dx, dy);
    }
    else if (event.key === '+' || event.key === '=') zoomAt(1.3);
    else if (event.key === '-') zoomAt(1 / 1.3);
    else if (event.key === '0') $('home').click();
    else return;
    event.preventDefault();
  });

  $('zoom-in').addEventListener('click', () => zoomAt(1.6));
  $('zoom-out').addEventListener('click', () => zoomAt(1 / 1.6));
  $('home').addEventListener('click', goHome);
  $('flat').addEventListener('click', () => setSolid(false));
  $('solid').addEventListener('click', () => setSolid(true));
  $('close').addEventListener('click', () => select(null));
  $('follow').addEventListener('click', () => {
    const follow = !state.follow;
    setFollow(follow);
    flight = null;
    if (follow) {
      const zoom = Math.max(homeZoom() * 4, state.view.zoom);
      const target = state.selected;
      flyTo(() => ({ ...focusOn(target), zoom }));
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const typing = event.target.closest?.('input, select, button, summary, a');
    if (event.key === 'Escape') select(null);
    else if (event.key === ' ' && !typing) {
      event.preventDefault();
      setPlaying(!state.playing);
    } else if (event.key === '/' && !typing) {
      event.preventDefault();
      $('query').focus();
    }
  });

  new ResizeObserver(resize).observe(canvas);
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    renderer = null;
    status('The graphics driver reset. Restoring the map.');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    renderer = new Renderer(canvas, catalog, '#0b0f24');
    renderer.upload(0, catalog.loaded * 16);
    status('');
    invalidate();
  });
}

// ---------------------------------------------------------------- start

function status(text, corner = false) {
  $('status').textContent = text;
  $('status').hidden = !text;
  $('status').classList.toggle('corner', corner);
}

async function start() {
  try {
    catalog = await Catalog.open();
  } catch (error) {
    status(`No catalogue found (${error.message}). Run python3 tools/update_data.py, then reload.`);
    return;
  }
  renderer = new Renderer(canvas, catalog, '#0b0f24');
  overlay = new Overlay(overlayCanvas, catalog);
  setUpTime();
  setUpLegend();
  setUpSearch();
  setUpMap();
  resize();
  if (location.hash === '#3d') setSolid(true);
  showDate();
  setPlaying(state.playing);

  const names = catalog.loadNames().then(() => {
    overlay.namesReady();
    invalidate();
  });
  const objects = catalog.loadObjects((from, to) => {
    renderer?.upload(from, to);
    const done = Math.floor((catalog.loaded / catalog.count) * 100);
    status(done < 100 ? `Loading objects, ${done}%` : '', true);
    if (catalog.loaded <= state.count + 5000) invalidate();
  });
  await Promise.all([names, objects]);
  invalidate();
  await catalog.loadDetails(); // only needed for search by designation and the details panel
  if (state.selected) showFacts(performance.now());
}

start().catch((error) => {
  console.error(error);
  status(`Something went wrong: ${error.message}`);
});
