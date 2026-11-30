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
//! **Feather Object** moves the object's edge inwards by a radius and fades the last part of that
//! in. The same transform, with cost 0 at fully transparent pixels, gives each pixel's distance to
//! the nearest transparent one, and the alpha is scaled by a ramp over that distance. Pixels past
//! the image are not transparent unless the document's edges are asked to count.

use crate::artistic::{check_image, to_u8};

/// The widest line Outline Object draws, in pixels.
pub const OUTLINE_OBJECT_MAX_WIDTH: f32 = 100.0;
/// The largest Feather Object radius, in pixels.
pub const FEATHER_OBJECT_MAX_RADIUS: u32 = 100;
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

/// The frame Feather Object runs in: where the image sits in the document, so the document's
/// edges can count as edges of the object.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeatherFrame {
    /// The image's top-left corner in document pixels.
    pub origin: (i32, i32),
    /// The document's size in pixels.
    pub document: (i32, i32),
}

/// How much of a pixel's alpha Feather Object keeps, from the squared distance `cost` between the
/// pixel's centre and the nearest transparent pixel's. The pixel lies `sqrt(cost) - 0.5` inside the
/// object. Nothing is kept up to `radius - softness` pixels inside, everything from `radius` on,
/// with an eased rise between. Without softness the rise is one antialiased pixel at `radius`.
fn feather_keep(cost: f32, radius: f32, softness: f32) -> f32 {
    let depth = cost.sqrt() - 0.5;
    let soft = softness.min(radius);
    if soft < 1.0 {
        return (depth - radius + 0.5).clamp(0.0, 1.0);
    }
    let t = ((depth - (radius - soft)) / soft).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Feather Object of a straight-alpha RGBA8 image. The object's edge moves `radius` pixels
/// (0..=100) inwards, and the last `softness` pixels of that (0..=100, at most the radius) fade in:
/// softness 0 cuts the edge hard, softness equal to the radius fades over the whole of it. The
/// colors are kept. With `fade_document_edges`, the edges of the document in `frame` count as edges
/// of the object; otherwise an object that runs off the document is not faded there.
pub fn feather_object_rgba8(
    src: &[u8],
    width: usize,
    height: usize,
    radius: u32,
    softness: u32,
    fade_document_edges: bool,
    frame: FeatherFrame,
) -> Result<Vec<u8>, String> {
    check_image(src, width, height)?;
    if radius > FEATHER_OBJECT_MAX_RADIUS || softness > FEATHER_OBJECT_MAX_RADIUS {
        return Err(format!(
            "radius and softness must be 0..=100, got {radius} and {softness}"
        ));
    }
    let reach = radius as usize + 1;
    let pixels = src.as_chunks::<4>().0;
    let seeds: Vec<f32> = pixels
        .iter()
        .map(|px| if px[3] == 0 { 0.0 } else { FAR })
        .collect();
    let columns = min_plus(&seeds, width, height, reach, false);
    let costs = min_plus(&columns, width, height, reach, true);

    let (radius, softness) = (radius as f32, softness as f32);
    let mut out = Vec::with_capacity(src.len());
    for (i, (px, &found)) in pixels.iter().zip(&costs).enumerate() {
        let mut cost = found;
        if fade_document_edges {
            let x = frame.origin.0 + (i % width) as i32;
            let y = frame.origin.1 + (i / width) as i32;
            let across = x.min(frame.document.0 - 1 - x);
            let down = y.min(frame.document.1 - 1 - y);
            let edge = (across.min(down) + 1).max(0) as f32;
            cost = cost.min(edge * edge);
        }
        let keep = feather_keep(cost, radius, softness);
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

    const FRAME: FeatherFrame = FeatherFrame {
        origin: (0, 0),
        document: (41, 41),
    };

    /// The alphas along row 20 of a feathered 25 px square that starts at x = 8, from its edge in.
    fn feathered_row(radius: u32, softness: u32) -> Vec<u8> {
        let src = square(41, 8, 33, [200, 100, 50]);
        let out = feather_object_rgba8(&src, 41, 41, radius, softness, false, FRAME).unwrap();
        (8..21).map(|x| pixel(&out, 41, x, 20)[3]).collect()
    }

    #[test]
    fn a_soft_feather_fades_over_the_whole_radius() {
        let alphas = feathered_row(6, 6);
        assert!(
            alphas.windows(2).all(|pair| pair[0] <= pair[1]),
            "{alphas:?}"
        );
        assert!(alphas[0] > 0 && alphas[0] < 16, "{alphas:?}");
        assert!(alphas[5] > 240 && alphas[5] < 255, "{alphas:?}");
        assert_eq!(alphas[6], 255, "{alphas:?}");
    }

    #[test]
    fn a_hard_feather_cuts_exactly_the_radius_off_the_edge() {
        let alphas = feathered_row(6, 0);
        assert_eq!(&alphas[..6], &[0; 6], "{alphas:?}");
        assert_eq!(alphas[6], 255, "{alphas:?}");
    }

    #[test]
    fn softness_fades_only_the_last_pixels_of_the_radius() {
        // Ten pixels in, the last four of them soft: six are cut, then the fade, then the object.
        let alphas = feathered_row(10, 4);
        assert_eq!(&alphas[..6], &[0; 6], "{alphas:?}");
        assert!(alphas[6] > 0 && alphas[6] < 40, "{alphas:?}");
        assert!(alphas[9] > 215 && alphas[9] < 255, "{alphas:?}");
        assert_eq!(alphas[10], 255, "{alphas:?}");
        // A softness past the radius is the radius.
        assert_eq!(feathered_row(6, 50), feathered_row(6, 6));
    }

    #[test]
    fn feather_keeps_the_colors_and_what_is_transparent() {
        let src = square(41, 8, 33, [200, 100, 50]);
        let out = feather_object_rgba8(&src, 41, 41, 6, 6, false, FRAME).unwrap();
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
        let out = feather_object_rgba8(&src, 21, 21, 4, 2, false, FRAME).unwrap();
        for (after, before) in out.as_chunks::<4>().0.iter().zip(src.as_chunks::<4>().0) {
            assert!(after[3] <= before[3]);
        }
    }

    #[test]
    fn feather_keeps_an_object_that_fills_the_image_and_a_zero_radius() {
        let full = square(8, 0, 8, [5, 6, 7]);
        assert_eq!(
            feather_object_rgba8(&full, 8, 8, 10, 10, false, FRAME).unwrap(),
            full
        );
        let src = square(9, 3, 6, [1, 2, 3]);
        assert_eq!(
            feather_object_rgba8(&src, 9, 9, 0, 5, false, FRAME).unwrap(),
            src
        );
    }

    /// A 20 x 9 image whose left half is opaque, so the object touches three of its edges.
    fn half_filled() -> Vec<u8> {
        let mut src = vec![0u8; 20 * 9 * 4];
        for y in 0..9 {
            for x in 0..10 {
                src[(y * 20 + x) * 4 + 3] = 255;
            }
        }
        src
    }

    #[test]
    fn feather_does_not_fade_where_the_object_runs_off_the_image() {
        let frame = FeatherFrame {
            origin: (0, 0),
            document: (20, 9),
        };
        let out = feather_object_rgba8(&half_filled(), 20, 9, 3, 0, false, frame).unwrap();
        assert_eq!(pixel(&out, 20, 0, 4)[3], 255);
        assert_eq!(pixel(&out, 20, 0, 0)[3], 255);
        assert_eq!(pixel(&out, 20, 9, 4)[3], 0);
    }

    #[test]
    fn feather_fades_at_the_document_edges_when_asked() {
        let frame = FeatherFrame {
            origin: (0, 0),
            document: (20, 9),
        };
        let out = feather_object_rgba8(&half_filled(), 20, 9, 3, 0, true, frame).unwrap();
        assert_eq!(pixel(&out, 20, 0, 4)[3], 0);
        assert_eq!(pixel(&out, 20, 2, 4)[3], 0);
        assert_eq!(pixel(&out, 20, 4, 4)[3], 255);
        assert_eq!(pixel(&out, 20, 4, 2)[3], 0);
        // The image is a part of a larger document: only its top and bottom are document edges.
        let inner = FeatherFrame {
            origin: (30, 0),
            document: (100, 9),
        };
        let out = feather_object_rgba8(&half_filled(), 20, 9, 3, 0, true, inner).unwrap();
        assert_eq!(pixel(&out, 20, 0, 4)[3], 255);
        assert_eq!(pixel(&out, 20, 0, 2)[3], 0);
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
        assert!(feather_object_rgba8(&src, 2, 2, 101, 0, false, FRAME).is_err());
        assert!(feather_object_rgba8(&src, 2, 2, 5, 101, false, FRAME).is_err());
        assert!(feather_object_rgba8(&src[..8], 2, 2, 1, 0, false, FRAME).is_err());
    }
}
