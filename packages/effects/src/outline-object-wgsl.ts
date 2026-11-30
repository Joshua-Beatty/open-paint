import { ARTISTIC_HELPERS_WGSL } from "./artistic-wgsl-common";

/** Bytes of the `Params` uniform of the Outline Object shader (twelve 4-byte fields). */
export const OUTLINE_OBJECT_PARAMS_BYTES = 48;

/**
 * WGSL twin of `object_edge::outline_object_rgba8`. The stages are the entry points, run in order:
 * `seed_columns` writes each pixel's least cost along its column into `plane_a` (the cost of a
 * pixel comes from its alpha and the line width), `min_rows` takes the least along the row into
 * `plane_b`, which is the squared distance to the object's edge, and `composite` turns it into the
 * line's coverage and draws the object over the line. `reach` is the Rust `outline_object_reach`.
 * Bindings: 0 `Params`, 1 the source, 2 and 3 the planes, 4 the output, as packed RGBA8 `u32`
 * words or `f32` values.
 */
export const OUTLINE_OBJECT_WGSL = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  reach: i32,
  only_outline: u32,
  line_width: f32,
  softness: f32,
  r: f32,
  g: f32,
  b: f32,
  a: f32,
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
  let alpha = word >> 24u;
  if (alpha == 0u) {
    return FAR;
  }
  let e = 0.5 - f32(alpha) / 255.0;
  return 2.0 * p.line_width * e - e * e;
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

@compute @workgroup_size(8, 8)
fn composite(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.width || id.y >= p.height) {
    return;
  }
  let i = id.y * p.width + id.x;
  let s = src[i];
  let reached = sqrt(max(plane_b[i], 0.0));
  let t = clamp((p.line_width + 0.5 - reached) / (1.0 + p.softness * p.line_width), 0.0, 1.0);
  let coverage = t + p.softness * (t * t * (3.0 - 2.0 * t) - t);
  let a = channel(s, 3u);
  let under = p.a * coverage * (1.0 - a);
  if (p.only_outline == 1u) {
    if (under > 0.0) {
      dst[i] = pack_rgba(to_u8(p.r), to_u8(p.g), to_u8(p.b), to_u8(under));
    } else {
      dst[i] = 0u;
    }
    return;
  }
  if (under <= 0.0) {
    dst[i] = s;
    return;
  }
  let alpha_out = a + under;
  let color = vec3<f32>(p.r, p.g, p.b);
  let source = vec3<f32>(channel(s, 0u), channel(s, 1u), channel(s, 2u));
  let straight = (source * a + color * under) / alpha_out;
  dst[i] = pack_rgba(to_u8(straight.x), to_u8(straight.y), to_u8(straight.z), to_u8(alpha_out));
}
`;
