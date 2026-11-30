import { outline_object_reach, outline_object_rgba8 } from "@openpaint/cpu";
import type { Surface } from "@openpaint/document";
import { type EffectDescriptor, EXTENSION_API_MAJOR } from "@openpaint/extension-api";
import {
  type ColorValue,
  definePropertySchema,
  numberValue,
  type PropertySchema,
  type PropertyValues,
  resolveValues,
} from "@openpaint/properties";
import { distortedSurface, surfaceBytes } from "./distortion";
import type { EffectBinding, EffectColors } from "./framework/binding";

export const OUTLINE_OBJECT_ID = "outline-object";

/** The line color of a dialog that is opened without the primary color: opaque black. */
const DEFAULT_COLOR: ColorValue = { r: 0, g: 0, b: 0, a: 1 };

/** Parameters of Outline Object. */
export interface OutlineObjectParams {
  /** The line's width, 1 to 50 whole pixels (the engine accepts 0 to 100). */
  readonly width: number;
  /**
   * How many of the width's outer pixels fade out, 0 to 50 whole pixels and at most the width.
   * 0 draws a solid line, and the width fades the whole line.
   */
  readonly softness: number;
  /** The line color, straight, in the document's space. Its alpha is the line's opacity. */
  readonly color: ColorValue;
  /** Whether only the line is drawn, without the object and what it covers. */
  readonly onlyOutline: boolean;
}

/**
 * The Outline Object schema: Width, Softness, Color and Only draw outline. The color defaults to
 * the primary color, which the runtime passes when the dialog opens.
 */
export function outlineObjectSchema(color: ColorValue = DEFAULT_COLOR): PropertySchema {
  return definePropertySchema({
    properties: [
      {
        kind: "int32",
        key: "width",
        label: "property.width",
        defaultValue: 3,
        min: 1,
        max: 50,
      },
      {
        kind: "int32",
        key: "softness",
        label: "property.softness",
        defaultValue: 0,
        min: 0,
        max: 50,
        control: { footnote: "property.outlineSoftnessNote" },
      },
      {
        kind: "color",
        key: "color",
        label: "property.color",
        defaultValue: color,
        alphaMode: "supportsAlpha",
      },
      {
        kind: "boolean",
        key: "onlyOutline",
        label: "property.noCaption",
        defaultValue: false,
        control: {
          description: "property.onlyDrawOutline",
          footnote: "property.objectEdgeNote",
        },
      },
    ],
  });
}

export function outlineObjectDescriptor(): EffectDescriptor {
  return {
    id: OUTLINE_OBJECT_ID,
    apiVersion: EXTENSION_API_MAJOR,
    label: "effect.outlineObject",
    icon: "icon.outlineObject",
    category: "effect",
    submenu: "object",
    configurable: true,
    kind: "gpuImage",
    schema: outlineObjectSchema(),
    options: { gpu: { workingSpace: "document", inputAlpha: "straight", outputAlpha: "straight" } },
  };
}

function unit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function colorOf(values: PropertyValues, key: string): ColorValue {
  const value = values[key];
  if (typeof value === "object" && "r" in value && "g" in value && "b" in value && "a" in value) {
    return { r: unit(value.r), g: unit(value.g), b: unit(value.b), a: unit(value.a) };
  }
  throw new TypeError(`Property "${key}" is not a color.`);
}

/** Reads Outline Object's parameters from property values, clamped to the schema. */
export function outlineObjectParams(values: PropertyValues): OutlineObjectParams {
  const resolved = resolveValues(outlineObjectSchema(), values);
  return {
    width: numberValue(resolved, "width"),
    softness: numberValue(resolved, "softness"),
    color: colorOf(resolved, "color"),
    onlyOutline: resolved.onlyOutline === true,
  };
}

/**
 * How many pixels around a pixel the line's distance search looks, from the Rust
 * `outline_object_reach`. The WGSL twin loops over the same range. Requires the WASM kernels.
 */
export function outlineObjectReach(params: OutlineObjectParams): number {
  return outline_object_reach(params.width);
}

/** The part of the line that fades, 0 to 1, which the kernels take: Softness over Width. */
export function outlineObjectSoftness(params: OutlineObjectParams): number {
  if (params.width <= 0) return 0;
  return Math.min(params.softness, params.width) / params.width;
}

/** The Rust reference of Outline Object: the object over its outline, as a new surface. */
export function outlineObjectCpu(input: Surface, params: OutlineObjectParams): Surface {
  const { color } = params;
  const out = outline_object_rgba8(
    surfaceBytes(input),
    input.width,
    input.height,
    params.width,
    outlineObjectSoftness(params),
    color.r,
    color.g,
    color.b,
    color.a,
    params.onlyOutline,
  );
  return distortedSurface(input, out);
}

/** The host binding of Outline Object: its descriptor, parameter reader and CPU reference. */
export function outlineObjectBinding(): EffectBinding<OutlineObjectParams> {
  return {
    descriptor: outlineObjectDescriptor(),
    params: outlineObjectParams,
    cpu: outlineObjectCpu,
    dialogSchema: (colors: EffectColors) => outlineObjectSchema(colors.primary),
  };
}
