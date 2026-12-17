// Turns map space into pixels. The renderer, labels and hit testing all use the
// same camera, so the GPU and the overlay always agree.
//
// Map space has the Sun at the origin, x and y in the plane of Earth's orbit and
// z to the north of it. At pitch 0 the camera looks straight down on that plane;
// at 90 degrees it looks along it. `focus` sits in the middle of the view.

const DISTANCE = 3.2; // from camera to focus at zoom 1, in map units
export const NEAR = 0.05; // things nearer than this share of the distance are cut

export function makeCamera(view, width, height, centerY, fit) {
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
  const right = [cy, -sy, 0];
  const up = [sy * cp, cy * cp, sp];
  const toward = [-sy * sp, -cy * sp, cp];
  const scale = fit * view.zoom;
  const perspective = (view.depth * view.zoom) / DISTANCE;
  const center = [width / 2, centerY];

  return {
    width, height, center, scale, perspective,
    focus: [view.x, view.y, view.z],
    // Column by column, as WebGL wants it.
    turn: [0, 1, 2].flatMap((k) => [right[k], up[k], toward[k]]),

    /** CSS pixels, then depth: 1 at the focus, less nearer, more beyond. */
    project([x, y, z]) {
      const dx = x - view.x, dy = y - view.y, dz = z - view.z;
      const depth = 1 - perspective * (toward[0] * dx + toward[1] * dy + toward[2] * dz);
      const size = scale / Math.max(depth, NEAR);
      return [
        center[0] + size * (right[0] * dx + right[1] * dy),
        center[1] - size * (up[0] * dx + up[1] * dy + up[2] * dz),
        depth,
      ];
    },

    /**
     * The map-space step matching a move in pixels across the screen. It stays
     * level with the plane where it can, so panning doesn't wander off it.
     */
    step(px, py) {
      const move = right.map((r, k) => (r * px - up[k] * py) / scale);
      if (Math.abs(toward[2]) < 0.25) return move;
      const slide = move[2] / toward[2];
      return move.map((value, k) => value - toward[k] * slide);
    },
  };
}
