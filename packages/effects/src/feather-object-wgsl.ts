import { ARTISTIC_HELPERS_WGSL } from "./artistic-wgsl-common";

/** Bytes of the `Params` uniform of the Feather Object shader (twelve 4-byte fields). */
export const FEATHER_OBJECT_PARAMS_BYTES = 48;

/**
 * WGSL twin of `object_edge::feather_object_rgba8`. The stages are the entry points, run in order:
 * `seed_columns` writes each pixel's squared distance to the nearest fully transparent pixel of
 * its column into `plane_a`, `min_rows` takes the least along the row into `plane_b`, and `fade`
 * scales the alpha by the ramp over that distance, counting the document's edges when asked.
 * `reach` is the radius plus one. Bindings: 0 `Params`, 1 the source, 2 and 3 the planes, 4 the
 * output, as packed RGBA8 `u32` words or `f32` values.
 */
export const FEATHER_OBJECT_WGSL = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  reach: i32,
  fade_edges: u32,
  radius: f32,
  softness: f32,
  origin_x: i32,
  origin_y: i32,
  document_width: i32,
  document_height: i32,
  pad0: u32,
  pad1: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> plane_a: array<f32>;
@group(0) @binding(3) var<storage, read_write> plane_b: array<f32>;
@group(0) @binding(4) var<storage, read_write> dst: array<u32>;

${ARTISTIC_HELPERS_WGSL}

const FAR = 1.0e9;

fn seed_cost(word: u32) -> f32 {
  if ((word >> 24u) == 0u) {
    return 0.0;
  }
  return FAR;
}

@compute @workgroup_size(8, 8)
fn seed_columns(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.width || id.y >= p.height) {
    return;
  }
  let y = i32(id.y);
  let first = max(y - p.reach, 0);
  let last = min(y + p.reach, i32(p.height) - 1);
  var best = FAR;
  for (var k = first; k <= last; k++) {
    let offset = f32(abs(k - y));
    best = min(best, offset * offset + seed_cost(src[u32(k) * p.width + id.x]));
  }
  plane_a[id.y * p.width + id.x] = best;
}

@compute @workgroup_size(8, 8)
fn min_rows(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.width || id.y >= p.height) {
    return;
  }
  let x = i32(id.x);
  let first = max(x - p.reach, 0);
  let last = min(x + p.reach, i32(p.width) - 1);
  var best = FAR;
  for (var k = first; k <= last; k++) {
    let offset = f32(abs(k - x));
    best = min(best, offset * offset + plane_a[id.y * p.width + u32(k)]);
  }
  plane_b[id.y * p.width + id.x] = best;
}

fn feather_keep(cost: f32) -> f32 {
  let depth = sqrt(cost) - 0.5;
  let soft = min(p.softness, p.radius);
  if (soft < 1.0) {
    return clamp(depth - p.radius + 0.5, 0.0, 1.0);
  }
  let t = clamp((depth - (p.radius - soft)) / soft, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

@compute @workgroup_size(8, 8)
fn fade(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.width || id.y >= p.height) {
    return;
  }
  let i = id.y * p.width + id.x;
  let s = src[i];
  var cost = plane_b[i];
  if (p.fade_edges == 1u) {
    let x = p.origin_x + i32(id.x);
    let y = p.origin_y + i32(id.y);
    let across = min(x, p.document_width - 1 - x);
    let down = min(y, p.document_height - 1 - y);
    let edge = f32(max(min(across, down) + 1, 0));
    cost = min(cost, edge * edge);
  }
  dst[i] = (s & 0x00ffffffu) | (to_u8(channel(s, 3u) * feather_keep(cost)) << 24u);
}
`;
