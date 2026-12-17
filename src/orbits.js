// Two-body orbits: heliocentric J2000 ecliptic coordinates, in au and days.
// The vertex shader in renderer.js does the same calculation for every object.

export const GAUSS_DEG = 0.9856076686; // degrees per day for a 1 au orbit
export const KM_PER_AU = 149597870.7;
const RAD = Math.PI / 180;

// Distances on the map are normally compressed: log(1 + r / KNEE), scaled so
// that EDGE au sits at 1. `real` blends from that (0) to true distances (1).
export const KNEE = 0.15;
export const EDGE = 70;
const LOG_EDGE = Math.log(1 + EDGE / KNEE);
export function mapRadius(au, real) {
  const compressed = Math.log(1 + au / KNEE) / LOG_EDGE;
  return compressed + (au / EDGE - compressed) * real;
}

/**
 * Position to map space. In 3D (depth 1) directions are true and only the
 * distance changes. The flat map (depth 0) lays each object down on the plane,
 * still at its full distance from the Sun.
 */
export function toMap([x, y, z], { depth, real }) {
  const distance = Math.hypot(x, y, z) || 1e-9;
  const radius = mapRadius(distance, real);
  const solid = (radius / distance) * depth;
  const flat = (radius / (Math.hypot(x, y) || 1e-9)) * (1 - depth);
  return [x * (solid + flat), y * (solid + flat), z * solid];
}

/** Eccentric anomaly from mean anomaly, both in radians. */
export function solveKepler(M, e) {
  M -= 2 * Math.PI * Math.round(M / (2 * Math.PI));
  let E = M + 0.85 * e * Math.sign(M);
  for (let k = 0; k < 6; k++) {
    const s = e * Math.sin(E);
    const c = e * Math.cos(E);
    const f = E - s - M;
    const f1 = 1 - c;
    E -= f / (f1 - (0.5 * f * s) / f1);
  }
  return E;
}

/** Position at eccentric anomaly E. Angles in the elements are degrees. */
export function positionAt({ a, e, i, node, peri }, E) {
  const x = a * (Math.cos(E) - e);
  const y = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const cw = Math.cos(peri * RAD), sw = Math.sin(peri * RAD);
  const cn = Math.cos(node * RAD), sn = Math.sin(node * RAD);
  const ci = Math.cos(i * RAD), si = Math.sin(i * RAD);
  return [
    x * (cw * cn - sw * sn * ci) - y * (sw * cn + cw * sn * ci),
    x * (cw * sn + sw * cn * ci) - y * (sw * sn - cw * cn * ci),
    x * sw * si + y * cw * si,
  ];
}

export const motion = (a) => GAUSS_DEG / a ** 1.5; // degrees per day
export const periodYears = (a) => a ** 1.5;

// Jupiter's trojans keep pace with it, swaying slowly around a point 60 degrees
// ahead (the Greek camp) or behind. Left to their own periods they would drift
// right out of their camps within decades. The sway really takes from about 145
// years up, depending on its width; 155 fitted JPL Horizons well for 60 of them.
export const JUPITER_MOTION = 3034.74612775 / 36525; // degrees per day
export const SWAY_RATE = 360 / (155 * 365.25);
export const jupiterLongitude = (jd) => 34.39644051 + JUPITER_MOTION * (jd - 2451545);

/** How far a trojan is ahead of the middle of its camp, which is at +-60. */
export function campOffset({ M, node, peri }, camp, epoch) {
  const offset = M + node + peri - jupiterLongitude(epoch) - camp;
  return offset - 360 * Math.round(offset / 360);
}

/** Degrees of mean anomaly covered in `days`. */
function advance({ a, offset }, days) {
  if (offset === undefined) return motion(a) * days;
  const phase = SWAY_RATE * days * RAD;
  return JUPITER_MOTION * days + offset * (Math.cos(phase) - 1)
    + ((motion(a) - JUPITER_MOTION) / (SWAY_RATE * RAD)) * Math.sin(phase);
}

/**
 * Position `days` after the elements' epoch, where M is the mean anomaly.
 * Trojans also have an `offset`, from campOffset.
 */
export function propagate(el, days) {
  return positionAt(el, solveKepler((el.M + advance(el, days)) * RAD, el.e));
}

// JPL's approximate elements, each with its change per century: a, e,
// inclination, mean longitude, longitude of perihelion, node. JPL fitted them to
// 1800-2050; checked against Horizons they stay within 0.25 degrees to 2100.
// https://ssd.jpl.nasa.gov/planets/approx_pos.html
const PLANET_TABLE = [
  ['Mercury', 4879, [0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593],
    [0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081]],
  ['Venus', 12104, [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255],
    [0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418]],
  ['Earth', 12756, [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0],
    [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0]],
  ['Mars', 6792, [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891],
    [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343]],
  ['Jupiter', 142984, [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909],
    [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106]],
  ['Saturn', 120536, [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448],
    [-0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794]],
  ['Uranus', 51118, [19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.9542763, 74.01692503],
    [-0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281, 0.04240589]],
  ['Neptune', 49528, [30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574],
    [0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464, -0.00508664]],
];

export const PLANETS = PLANET_TABLE.map(([name, diameter]) => ({ name, diameter }));

/** A planet's elements on a Julian date, in the form `positionAt` takes. */
export function planetElements(index, jd) {
  const [, , base, rate] = PLANET_TABLE[index];
  const centuries = (jd - 2451545) / 36525;
  const [a, e, i, longitude, perihelion, node] = base.map((v, k) => v + rate[k] * centuries);
  return { a, e, i, node, peri: perihelion - node, M: longitude - perihelion };
}

export const planetPosition = (index, jd) => propagate(planetElements(index, jd), 0);

export const dateToJd = (date) => date.getTime() / 86400000 + 2440587.5;
export const jdToDate = (jd) => new Date((jd - 2440587.5) * 86400000);
