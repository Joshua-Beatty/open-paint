//! Object effects that follow an object's edge: Outline Object and Feather Object. Both read only
//! the layer's alpha to find the object and work in the document's space on straight-alpha RGBA8.
//! The WGSL twins in `packages/effects` run the same stages in the same order, so the GPU result
//! stays within ±1.
//!
//! **Outline Object** draws a line of a chosen width around the object, under it. The distance to
//! the object is a two-pass squared Euclidean distance transform over a cost per pixel: a
//! transparent pixel costs `FAR`, and a pixel of alpha `a` costs `2·w·e - e²` with `e = 0.5 - a`,
//! the distance from its centre to the object's edge inside it. With that cost the transform's
//! level `w²` lies exactly `w` pixels from the edge, so the line's outer edge is antialiased like
//! the object's own, also where the object's edge is.
//!
//! **Feather Object** fades the object's alpha towards its edge. The object's mask (alpha above
//! zero) is blurred with a Gaussian of σ = radius / 2 and the alpha is scaled by `2·blur - 1`,
//! which is 0 on a straight edge and reaches 0.95 `radius` pixels inside. Samples past the image
//! repeat its edge pixels, so an object that runs off the image is not faded there.

use crate::artistic::{check_image, to_u8};
use crate::blur::kernel;

/// The widest line Outline Object draws, in pixels.
pub const OUTLINE_OBJECT_MAX_WIDTH: f32 = 100.0;
/// The largest Feather Object radius, in pixels.
pub const FEATHER_OBJECT_MAX_RADIUS: f32 = 100.0;
/// The cost of a transparent pixel: farther than any line reaches.
const FAR: f32 = 1.0e9;

fn check_unit(name: &str, value: f32) -> Result<(), String> {
    if value.is_finite() && (0.0..=1.0).contains(&value) {
        Ok(())
    } else {
        Err(format!("{name} must be 0..=1, got {value}"))
    }
}

/// How many pixels around a pixel Outline Object searches for the object: `ceil(width) + 1`. No
/// pixel farther away can be within the line.
pub fn outline_object_reach(width: f32) -> Result<usize, String> {
    if !(width.is_finite() && (0.0..=OUTLINE_OBJECT_MAX_WIDTH).contains(&width)) {
        return Err(format!("width must be 0..=100, got {width}"));
    }
    Ok(width.ceil() as usize + 1)
}

/// The cost of a pixel of alpha byte `alpha` for a line of `width` pixels (see the module docs).
fn seed_cost(alpha: u8, width: f32) -> f32 {
    if alpha == 0 {
        return FAR;
    }
    let e = 0.5 - f32::from(alpha) / 255.0;
    2.0 * width * e - e * e
}

/// One pass of the distance transform over a `width` x `height` plane: the least of
/// `offset² + plane[neighbor]` over the neighbors within `reach` along one axis, inside the image.
fn min_plus(
    plane: &[f32],
    width: usize,
    height: usize,
    reach: usize,
    horizontal: bool,
) -> Vec<f32> {
    let mut out = Vec::with_capacity(width * height);
    let (len, stride) = if horizontal {
        (width, 1)
    } else {
        (height, width)
    };
    for y in 0..height {
        for x in 0..width {
            let at = if horizontal { x } else { y };
            let start = y * width + x - at * stride;
            let from = at.saturating_sub(reach);
            let to = (at + reach).min(len - 1);
            let mut best = FAR;
            for k in from..=to {
                let offset = k.abs_diff(at) as f32;
                best = best.min(offset * offset + plane[start + k * stride]);
            }
            out.push(best);
        }
    }
    out
}

/// How much of a pixel the line covers, from the transform's value `cost` at it: 1 inside the line,
/// falling to 0 over the last pixel at its outer edge. `softness` stretches that fall inwards, over
/// the whole width at 1, and eases it.
fn line_coverage(cost: f32, width: f32, softness: f32) -> f32 {
    let distance = cost.max(0.0).sqrt();
    let t = ((width + 0.5 - distance) / (1.0 + softness * width)).clamp(0.0, 1.0);
    t + softness * (t * t * (3.0 - 2.0 * t) - t)
}

/// Outline Object of a straight-alpha RGBA8 image: a line of `line_width` pixels (0..=100) in
/// `color` (straight `[r, g, b, a]` on 0..=1, in the document's space) around the object, with the
/// object drawn over it. `softness` (0..=1) fades the line outwards. With `only_outline` the output
/// is the line alone, without the part the object covers.
pub fn outline_object_rgba8(
    src: &[u8],
    width: usize,
    height: usize,
    line_width: f32,
    softness: f32,
    color: [f32; 4],
    only_outline: bool,
) -> Result<Vec<u8>, String> {
    check_image(src, width, height)?;
    let reach = outline_object_reach(line_width)?;
    check_unit("softness", softness)?;
    for channel in color {
        check_unit("color", channel)?;
    }
    let pixels = src.as_chunks::<4>().0;
    let seeds: Vec<f32> = pixels
        .iter()
        .map(|px| seed_cost(px[3], line_width))
        .collect();
    let columns = min_plus(&seeds, width, height, reach, false);
    let costs = min_plus(&columns, width, height, reach, true);

    let mut out = Vec::with_capacity(src.len());
    for (px, &cost) in pixels.iter().zip(&costs) {
        let line = color[3] * line_coverage(cost, line_width, softness);
        let a = f32::from(px[3]) / 255.0;
        let under = line * (1.0 - a);
        if only_outline {
            if under > 0.0 {
                out.extend([
                    to_u8(color[0]),
                    to_u8(color[1]),
                    to_u8(color[2]),
                    to_u8(under),
                ]);
            } else {
                out.extend([0, 0, 0, 0]);
            }
        } else if under > 0.0 {
            let alpha_out = a + under;
            for c in 0..3 {
                let channel = f32::from(px[c]) / 255.0 * a + color[c] * under;
                out.push(to_u8(channel / alpha_out));
            }
            out.push(to_u8(alpha_out));
        } else {
            out.extend(px);
        }
    }
    Ok(out)
}

/// The blur weights of Feather Object: a Gaussian of σ = radius / 2 over `blur::kernel`, so the
/// fade spans the radius. A radius of 0 gives `[1]`, which leaves the object as it is.
pub fn feather_object_weights(radius: f32) -> Result<Vec<f32>, String> {
    if !(radius.is_finite() && (0.0..=FEATHER_OBJECT_MAX_RADIUS).contains(&radius)) {
        return Err(format!("radius must be 0..=100, got {radius}"));
    }
    Ok(kernel(radius / 2.0))
}

/// One separable pass of `weights` (centered, odd length) over a plane. Samples outside the image
/// read its nearest edge pixel.
fn blur_clamp(
    plane: &[f32],
    width: usize,
    height: usize,
    weights: &[f32],
    horizontal: bool,
) -> Vec<f32> {
    let half = (weights.len() / 2) as isize;
    let mut out = Vec::with_capacity(width * height);
    for y in 0..height {
        for x in 0..width {
            let mut acc = 0.0f32;
            for (k, &weight) in weights.iter().enumerate() {
                let offset = k as isize - half;
                let index = if horizontal {
                    let sx = (x as isize + offset).clamp(0, width as isize - 1) as usize;
                    y * width + sx
                } else {
                    let sy = (y as isize + offset).clamp(0, height as isize - 1) as usize;
                    sy * width + x
                };
                acc += weight * plane[index];
            }
            out.push(acc);
        }
    }
    out
}

/// Feather Object of a straight-alpha RGBA8 image: the alpha fades to 0 at the object's edge over
/// about `radius` pixels (0..=100) and is unchanged further inside. The colors are kept.
pub fn feather_object_rgba8(
    src: &[u8],
    width: usize,
    height: usize,
    radius: f32,
) -> Result<Vec<u8>, String> {
    check_image(src, width, height)?;
    let weights = feather_object_weights(radius)?;
    let pixels = src.as_chunks::<4>().0;
    let mask: Vec<f32> = pixels
        .iter()
        .map(|px| if px[3] > 0 { 1.0 } else { 0.0 })
        .collect();
    let across = blur_clamp(&mask, width, height, &weights, true);
    let blurred = blur_clamp(&across, width, height, &weights, false);

    let mut out = Vec::with_capacity(src.len());
    for (px, &inside) in pixels.iter().zip(&blurred) {
        let keep = (2.0 * inside - 1.0).clamp(0.0, 1.0);
        out.extend([px[0], px[1], px[2], to_u8(f32::from(px[3]) / 255.0 * keep)]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BLACK: [f32; 4] = [0.0, 0.0, 0.0, 1.0];

    /// A transparent `size` x `size` image with an opaque square of `rgb` over `from..to` on both axes.
    fn square(size: usize, from: usize, to: usize, rgb: [u8; 3]) -> Vec<u8> {
        let mut src = vec![0u8; size * size * 4];
        for y in from..to {
            for x in from..to {
                let at = (y * size + x) * 4;
                src[at..at + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
            }
        }
        src
    }

    fn pixel(out: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
        let at = (y * width + x) * 4;
        [out[at], out[at + 1], out[at + 2], out[at + 3]]
    }

    #[test]
    fn a_whole_width_line_around_a_square_is_exactly_that_many_pixels_wide() {
        let src = square(21, 8, 13, [200, 100, 50]);
        let out = outline_object_rgba8(&src, 21, 21, 3.0, 0.0, BLACK, false).unwrap();
        // Left of the square on its middle row: three line pixels, then nothing.
        for x in 5..8 {
            assert_eq!(pixel(&out, 21, x, 10), [0, 0, 0, 255], "x {x}");
        }
        assert_eq!(pixel(&out, 21, 4, 10), [0, 0, 0, 0]);
        assert_eq!(pixel(&out, 21, 10, 4), [0, 0, 0, 0]);
        assert_eq!(pixel(&out, 21, 10, 15), [0, 0, 0, 255]);
        assert_eq!(pixel(&out, 21, 10, 16), [0, 0, 0, 0]);
        // The object keeps its pixels.
        assert_eq!(pixel(&out, 21, 10, 10), [200, 100, 50, 255]);
        assert_eq!(pixel(&out, 21, 8, 8), [200, 100, 50, 255]);
    }

    #[test]
    fn the_line_rounds_the_corners_of_a_square() {
        let src = square(21, 8, 13, [9, 9, 9]);
        let out = outline_object_rgba8(&src, 21, 21, 3.0, 0.0, BLACK, false).unwrap();
        // The pixel diagonally 3 away from the corner pixel is farther than 3 from the object.
        assert_eq!(pixel(&out, 21, 5, 5)[3], 0);
        assert_eq!(pixel(&out, 21, 6, 6)[3], 255);
    }

    #[test]
    fn a_fractional_width_ends_in_a_partly_covered_pixel() {
        let src = square(21, 8, 13, [9, 9, 9]);
        let out = outline_object_rgba8(&src, 21, 21, 2.5, 0.0, BLACK, false).unwrap();
        assert_eq!(pixel(&out, 21, 6, 10)[3], 255);
        let edge = pixel(&out, 21, 5, 10)[3];
        assert!((i32::from(edge) - 128).abs() <= 2, "edge {edge}");
        assert_eq!(pixel(&out, 21, 4, 10)[3], 0);
    }

    #[test]
    fn a_half_covered_edge_pixel_moves_the_line_by_half_a_pixel() {
        // The square's left column is half transparent, so its edge lies half a pixel further in.
        let mut src = square(21, 8, 13, [9, 9, 9]);
        for y in 8..13 {
            src[(y * 21 + 8) * 4 + 3] = 128;
        }
        let out = outline_object_rgba8(&src, 21, 21, 3.0, 0.0, BLACK, true).unwrap();
        assert_eq!(pixel(&out, 21, 6, 10)[3], 255);
        let edge = pixel(&out, 21, 5, 10)[3];
        assert!((i32::from(edge) - 128).abs() <= 2, "edge {edge}");
        assert_eq!(pixel(&out, 21, 4, 10)[3], 0);
    }

    #[test]
    fn the_object_is_drawn_over_the_line_in_its_color() {
        let mut src = square(9, 3, 6, [255, 255, 255]);
        let center = (4 * 9 + 4) * 4;
        src[center + 3] = 0;
        let red = [1.0, 0.0, 0.0, 1.0];
        let out = outline_object_rgba8(&src, 9, 9, 2.0, 0.0, red, false).unwrap();
        // The hole inside the object is filled by the line, and the object stays white.
        assert_eq!(pixel(&out, 9, 4, 4), [255, 0, 0, 255]);
        assert_eq!(pixel(&out, 9, 3, 3), [255, 255, 255, 255]);
        assert_eq!(pixel(&out, 9, 1, 4), [255, 0, 0, 255]);
    }

    #[test]
    fn only_outline_leaves_out_what_the_object_covers() {
        let src = square(9, 3, 6, [255, 255, 255]);
        let out = outline_object_rgba8(&src, 9, 9, 2.0, 0.0, BLACK, true).unwrap();
        assert_eq!(pixel(&out, 9, 4, 4), [0, 0, 0, 0]);
        assert_eq!(pixel(&out, 9, 2, 4), [0, 0, 0, 255]);
        assert_eq!(pixel(&out, 9, 0, 4), [0, 0, 0, 0]);
    }

    #[test]
    fn the_color_alpha_makes_the_line_translucent() {
        let src = square(9, 3, 6, [255, 255, 255]);
        let half = [0.0, 0.0, 1.0, 0.5];
        let out = outline_object_rgba8(&src, 9, 9, 2.0, 0.0, half, false).unwrap();
        assert_eq!(pixel(&out, 9, 2, 4), [0, 0, 255, 128]);
    }

    #[test]
    fn softness_fades_the_line_outwards() {
        let src = square(31, 13, 18, [9, 9, 9]);
        let out = outline_object_rgba8(&src, 31, 31, 8.0, 1.0, BLACK, true).unwrap();
        let alphas: Vec<u8> = (5..13).map(|x| pixel(&out, 31, x, 15)[3]).collect();
        assert!(
            alphas.windows(2).all(|pair| pair[0] <= pair[1]),
            "{alphas:?}"
        );
        assert!(alphas[0] < 40 && alphas[7] > 215, "{alphas:?}");
        assert_eq!(pixel(&out, 31, 4, 15)[3], 0);
    }

    #[test]
    fn a_transparent_image_and_a_zero_width_are_left_alone() {
        let hidden: Vec<u8> = [7u8, 8, 9, 0].iter().copied().cycle().take(64).collect();
        assert_eq!(
            outline_object_rgba8(&hidden, 4, 4, 5.0, 0.0, BLACK, false).unwrap(),
            hidden
        );
        let src = square(9, 3, 6, [1, 2, 3]);
        assert_eq!(
            outline_object_rgba8(&src, 9, 9, 0.0, 0.0, BLACK, false).unwrap(),
            src
        );
    }

    #[test]
    fn the_two_pass_transform_matches_a_search_of_every_pixel() {
        let (w, h) = (17usize, 13usize);
        let mut state = 12345u32;
        let alpha: Vec<u8> = (0..w * h)
            .map(|_| {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                match state >> 29 {
                    0 => 255,
                    1 => (state >> 16) as u8,
                    _ => 0,
                }
            })
            .collect();
        let line = 4.0;
        let reach = outline_object_reach(line).unwrap();
        let seeds: Vec<f32> = alpha.iter().map(|&a| seed_cost(a, line)).collect();
        let costs = min_plus(&min_plus(&seeds, w, h, reach, false), w, h, reach, true);
        for y in 0..h {
            for x in 0..w {
                let mut best = FAR;
                for qy in 0..h {
                    for qx in 0..w {
                        let (dx, dy) = (qx.abs_diff(x) as f32, qy.abs_diff(y) as f32);
                        best = best.min(dx * dx + (dy * dy + seeds[qy * w + qx]));
                    }
                }
                // Past the reach the transform may stop early; within the line it is exact.
                let limit = (line + 0.5) * (line + 0.5);
                if best <= limit || costs[y * w + x] <= limit {
                    assert_eq!(costs[y * w + x], best, "({x}, {y})");
                }
            }
        }
    }

    #[test]
    fn feather_fades_the_edge_and_keeps_the_inside_and_the_colors() {
        let src = square(41, 8, 33, [200, 100, 50]);
        let out = feather_object_rgba8(&src, 41, 41, 6.0).unwrap();
        let alphas: Vec<u8> = (8..21).map(|x| pixel(&out, 41, x, 20)[3]).collect();
        assert!(
            alphas.windows(2).all(|pair| pair[0] <= pair[1]),
            "{alphas:?}"
        );
        assert!(alphas[0] < 40, "{alphas:?}");
        assert!(alphas[7] > 240, "{alphas:?}");
        assert_eq!(alphas[12], 255, "{alphas:?}");
        assert_eq!(pixel(&out, 41, 20, 20), [200, 100, 50, 255]);
        assert_eq!(&pixel(&out, 41, 8, 20)[..3], &[200, 100, 50]);
        assert_eq!(pixel(&out, 41, 3, 20), [0, 0, 0, 0]);
    }

    #[test]
    fn feather_never_raises_an_alpha() {
        let mut src = square(21, 4, 17, [1, 2, 3]);
        for (i, px) in src.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            if px[3] > 0 {
                px[3] = (i * 37 % 255) as u8 + 1;
            }
        }
        let out = feather_object_rgba8(&src, 21, 21, 4.0).unwrap();
        for (after, before) in out.as_chunks::<4>().0.iter().zip(src.as_chunks::<4>().0) {
            assert!(after[3] <= before[3]);
        }
    }

    #[test]
    fn feather_keeps_an_object_that_fills_the_image_and_a_zero_radius() {
        let full = square(8, 0, 8, [5, 6, 7]);
        assert_eq!(feather_object_rgba8(&full, 8, 8, 10.0).unwrap(), full);
        let src = square(9, 3, 6, [1, 2, 3]);
        assert_eq!(feather_object_rgba8(&src, 9, 9, 0.0).unwrap(), src);
    }

    #[test]
    fn feather_does_not_fade_where_the_object_runs_off_the_image() {
        // The object touches the left edge of the image: no fade there, a fade on its right.
        let mut src = vec![0u8; 20 * 9 * 4];
        for y in 0..9 {
            for x in 0..10 {
                src[(y * 20 + x) * 4 + 3] = 255;
            }
        }
        let out = feather_object_rgba8(&src, 20, 9, 4.0).unwrap();
        assert_eq!(pixel(&out, 20, 0, 4)[3], 255);
        assert!(pixel(&out, 20, 9, 4)[3] < 60);
    }

    #[test]
    fn weights_are_a_gaussian_of_half_the_radius() {
        assert_eq!(feather_object_weights(0.0).unwrap(), vec![1.0]);
        assert_eq!(feather_object_weights(2.0).unwrap(), kernel(1.0));
    }

    #[test]
    fn rejects_bad_arguments() {
        let src = vec![0u8; 16];
        assert!(outline_object_rgba8(&src, 2, 2, -1.0, 0.0, BLACK, false).is_err());
        assert!(outline_object_rgba8(&src, 2, 2, 101.0, 0.0, BLACK, false).is_err());
        assert!(outline_object_rgba8(&src, 2, 2, f32::NAN, 0.0, BLACK, false).is_err());
        assert!(outline_object_rgba8(&src, 2, 2, 2.0, 1.5, BLACK, false).is_err());
        assert!(outline_object_rgba8(&src, 2, 2, 2.0, 0.0, [0.0, 0.0, 2.0, 1.0], false).is_err());
        assert!(outline_object_rgba8(&src[..8], 2, 2, 2.0, 0.0, BLACK, false).is_err());
        assert!(feather_object_rgba8(&src, 2, 2, -1.0).is_err());
        assert!(feather_object_rgba8(&src, 2, 2, 101.0).is_err());
        assert!(feather_object_rgba8(&src[..8], 2, 2, 1.0).is_err());
    }
}
