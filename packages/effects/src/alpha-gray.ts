import { alpha_to_gray_rgba8, gray_to_alpha_rgba8 } from "@openpaint/cpu";
import type { Surface } from "@openpaint/document";
import type { EffectDescriptor } from "@openpaint/extension-api";
import { type PropertySchema, type PropertyValues, resolveValues } from "@openpaint/properties";
import {
  type AdjustmentPlan,
  adjustmentDescriptor,
  adjustmentSchema,
  bytesOf,
  identityPlan,
  rgbaSurface,
} from "./adjustments";
import type { EffectBinding } from "./framework/binding";

export const ALPHA_TO_GRAY_ID = "alphaToGray";
export const GRAY_TO_ALPHA_ID = "grayToAlpha";

/** The op codes the WGSL twin switches on (`ADJUSTMENTS_WGSL`): plain, then inverted or white. */
export const ALPHA_TO_GRAY_OP = 13;
export const GRAY_TO_ALPHA_OP = 14;
export const ALPHA_TO_GRAY_INVERTED_OP = 15;
export const GRAY_TO_ALPHA_WHITE_OP = 16;

/** Parameters of Alpha to Gray. */
export interface AlphaToGrayParams {
  /** Whether opaque turns black and transparent white, instead of the other way round. */
  readonly invert: boolean;
}

/** The single color Gray to Alpha's result is made of. */
export const GRAY_TO_ALPHA_COLORS = ["black", "white"] as const;
export type GrayToAlphaColor = (typeof GRAY_TO_ALPHA_COLORS)[number];

/** Parameters of Gray to Alpha. */
export interface GrayToAlphaParams {
  /**
   * "black": the result is black, opaque where the image was dark. "white": the result is white,
   * opaque where the image was light.
   */
  readonly color: GrayToAlphaColor;
}

/** The Alpha to Gray schema: one Invert checkbox, off by default. */
export function alphaToGraySchema(): PropertySchema {
  return adjustmentSchema({
    properties: [
      {
        kind: "boolean",
        key: "invert",
        label: "property.noCaption",
        defaultValue: false,
        control: { description: "property.alphaToGrayInvert" },
      },
    ],
  });
}

/** The Gray to Alpha schema: the color of the result, black by default. */
export function grayToAlphaSchema(): PropertySchema {
  return adjustmentSchema({
    properties: [
      {
        kind: "choice",
        key: "color",
        label: "property.grayToAlphaColor",
        defaultValue: "black",
        control: { controlType: "radioButtons" },
        options: [
          { value: "black", label: "grayToAlpha.black" },
          { value: "white", label: "grayToAlpha.white" },
        ],
      },
    ],
  });
}

export function alphaToGrayDescriptor(): EffectDescriptor {
  return adjustmentDescriptor(
    ALPHA_TO_GRAY_ID,
    "effect.alphaToGray",
    "icon.alphaToGray",
    true,
    alphaToGraySchema(),
  );
}

export function grayToAlphaDescriptor(): EffectDescriptor {
  return adjustmentDescriptor(
    GRAY_TO_ALPHA_ID,
    "effect.grayToAlpha",
    "icon.grayToAlpha",
    true,
    grayToAlphaSchema(),
  );
}

/** Reads Alpha to Gray's parameters from property values. */
export function alphaToGrayParams(values: PropertyValues): AlphaToGrayParams {
  return { invert: resolveValues(alphaToGraySchema(), values).invert === true };
}

/** Reads Gray to Alpha's parameters from property values. */
export function grayToAlphaParams(values: PropertyValues): GrayToAlphaParams {
  const color = resolveValues(grayToAlphaSchema(), values).color;
  return { color: color === "white" ? "white" : "black" };
}

/**
 * The Rust reference of Alpha to Gray: the alpha as an opaque gray, white where the layer was
 * opaque and black where it was transparent, or the other way round with `invert`. The input is
 * not modified.
 */
export function alphaToGrayCpu(input: Surface, params: AlphaToGrayParams): Surface {
  return rgbaSurface(input, alpha_to_gray_rgba8(bytesOf(input), params.invert));
}

/**
 * The Rust reference of Gray to Alpha: black whose alpha is 255 minus the luma, or white whose
 * alpha is the luma. The pixel's own color and alpha are dropped. The input is not modified.
 */
export function grayToAlphaCpu(input: Surface, params: GrayToAlphaParams): Surface {
  return rgbaSurface(input, gray_to_alpha_rgba8(bytesOf(input), params.color === "white"));
}

/** The plan of Alpha to Gray for the WGSL twin: only its op. */
export function alphaToGrayPlan(params: AlphaToGrayParams): AdjustmentPlan {
  return identityPlan(params.invert ? ALPHA_TO_GRAY_INVERTED_OP : ALPHA_TO_GRAY_OP);
}

/** The plan of Gray to Alpha for the WGSL twin: only its op. */
export function grayToAlphaPlan(params: GrayToAlphaParams): AdjustmentPlan {
  return identityPlan(params.color === "white" ? GRAY_TO_ALPHA_WHITE_OP : GRAY_TO_ALPHA_OP);
}

/** The host binding of Alpha to Gray: its descriptor, parameter reader and CPU reference. */
export function alphaToGrayBinding(): EffectBinding<AlphaToGrayParams> {
  return { descriptor: alphaToGrayDescriptor(), params: alphaToGrayParams, cpu: alphaToGrayCpu };
}

/** The host binding of Gray to Alpha: its descriptor, parameter reader and CPU reference. */
export function grayToAlphaBinding(): EffectBinding<GrayToAlphaParams> {
  return { descriptor: grayToAlphaDescriptor(), params: grayToAlphaParams, cpu: grayToAlphaCpu };
}
