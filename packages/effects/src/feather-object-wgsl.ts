import { ARTISTIC_HELPERS_WGSL } from "./artistic-wgsl-common";

/** Bytes of the `Params` uniform of the Feather Object shader (four 4-byte fields). */
export const FEATHER_OBJECT_PARAMS_BYTES = 16;

/**
 * WGSL twin of `object_edge::feather_object_rgba8`. The stages are the entry points, run in order:
 * `blur_h` and `blur_v` write the Gaussian of the object's mask (alpha above zero) through
 * `plane_a` and `plane_b`, reading the nearest edge pixel past the image, and `fade` scales the
 * alpha by `2·blur - 1`. `weights` holds the kernel from Rust (`feather_object_weights`) and
 * `radius` its half-length. Bindings: 0 `Params`, 1 the source, 2 and 3 the planes, 4 the weights,
 * 5 the output, as packed RGBA8 `u32` words or `f32` values.
 */
export const FEATHER_OBJECT_WGSL = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  radius: i32,
  pad0: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> plane_a: array<f32>;
@group(0) @binding(3) var<storage, read_write> plane_b: array<f32>;
@group(0) @binding(4) var<storage, read> weights: array<f32>;
@group(0) @binding(5) var<storage, read_write> dst: array<u32>;

${ARTISTIC_HELPERS_WGSL}

fn mask_at(x: u32, y: u32) -> f32 {
  if ((src[y * p.width + x] >> 24u) > 0u) {
    return 1.0;
  }
  return 0.0;
}

@compute @workgroup_size(8, 8)
fn blur_h(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.width || id.y >= p.height) {
    return;
  }
  var acc = 0.0;
  let taps = 2 * p.radius + 1;
  for (var k = 0; k < taps; k++) {
    let sx = clamp(i32(id.x) + k - p.radius, 0, i32(p.width) - 1);
    acc = acc + weights[u32(k)] * mask_at(u32(sx), id.y);
  }
  plane_a[id.y * p.width + id.x] = acc;
}

@compute @workgroup_size(8, 8)
fn blur_v(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.width || id.y >= p.height) {
    return;
  }
  var acc = 0.0;
  let taps = 2 * p.radius + 1;
  for (var k = 0; k < taps; k++) {
    let sy = clamp(i32(id.y) + k - p.radius, 0, i32(p.height) - 1);
    acc = acc + weights[u32(k)] * plane_a[u32(sy) * p.width + id.x];
  }
  plane_b[id.y * p.width + id.x] = acc;
}

@compute @workgroup_size(8, 8)
fn fade(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.width || id.y >= p.height) {
    return;
  }
  let i = id.y * p.width + id.x;
  let s = src[i];
  let keep = clamp(2.0 * plane_b[i] - 1.0, 0.0, 1.0);
  dst[i] = (s & 0x00ffffffu) | (to_u8(channel(s, 3u) * keep) << 24u);
}
`;
