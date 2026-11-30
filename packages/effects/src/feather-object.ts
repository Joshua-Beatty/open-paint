import { feather_object_rgba8 } from "@openpaint/cpu";
import type { Surface } from "@openpaint/document";
import { type EffectDescriptor, EXTENSION_API_MAJOR } from "@openpaint/extension-api";
import {
  definePropertySchema,
  numberValue,
  type PropertySchema,
  type PropertyValues,
  resolveValues,
} from "@openpaint/properties";
import { distortedSurface, surfaceBytes } from "./distortion";
import type { EffectBinding, EffectDocumentSize, EffectRegionOrigin } from "./framework/binding";

export const FEATHER_OBJECT_ID = "feather-object";

/** Parameters of Feather Object. */
export interface FeatherObjectParams {
  /** How far the object's edge moves inwards, 0 to 50 whole pixels (the engine accepts 100). */
  readonly radius: number;
  /**
   * How many of the radius's last pixels fade in, 0 to 50 whole pixels and at most the radius.
   * 0 cuts the edge hard, and the radius fades over the whole of it.
   */
  readonly softness: number;
  /** Whether the document's edges count as edges of the object. */
  readonly fadeCanvasEdges: boolean;
  /** The region's top-left corner in document pixels. Undefined reads as (0, 0). */
  readonly origin: EffectRegionOrigin | undefined;
  /** The document size. Undefined reads as the input's own size. */
  readonly document: EffectDocumentSize | undefined;
}

/** The Feather Object schema: Radius, Softness and the canvas-edge checkbox. */
export function featherObjectSchema(): PropertySchema {
  return definePropertySchema({
    properties: [
      {
        kind: "int32",
        key: "radius",
        label: "property.radius",
        defaultValue: 5,
        min: 0,
        max: 50,
      },
      {
        kind: "int32",
        key: "softness",
        label: "property.softness",
        defaultValue: 5,
        min: 0,
        max: 50,
        control: { footnote: "property.featherSoftnessNote" },
      },
      {
        kind: "boolean",
        key: "fadeCanvasEdges",
        label: "property.noCaption",
        defaultValue: false,
        control: {
          description: "property.fadeCanvasEdges",
          footnote: "property.objectEdgeNote",
        },
      },
    ],
  });
}

export function featherObjectDescriptor(): EffectDescriptor {
  return {
    id: FEATHER_OBJECT_ID,
    apiVersion: EXTENSION_API_MAJOR,
    label: "effect.featherObject",
    icon: "icon.featherObject",
    category: "effect",
    submenu: "object",
    configurable: true,
    kind: "gpuImage",
    schema: featherObjectSchema(),
    options: { gpu: { workingSpace: "document", inputAlpha: "straight", outputAlpha: "straight" } },
  };
}

/** Reads Feather Object's parameters from property values, clamped to the schema. */
export function featherObjectParams(
  values: PropertyValues,
  document?: EffectDocumentSize,
  _instanceSeed?: number,
  regionOrigin?: EffectRegionOrigin,
): FeatherObjectParams {
  const resolved = resolveValues(featherObjectSchema(), values);
  return {
    radius: numberValue(resolved, "radius"),
    softness: numberValue(resolved, "softness"),
    fadeCanvasEdges: resolved.fadeCanvasEdges === true,
    origin: regionOrigin,
    document,
  };
}

/** The document size and origin a run uses: the input's own size at (0, 0) when none is given. */
export function featherObjectFrame(
  params: FeatherObjectParams,
  input: { readonly width: number; readonly height: number },
): { readonly document: EffectDocumentSize; readonly origin: EffectRegionOrigin } {
  return {
    document: params.document ?? { width: input.width, height: input.height },
    origin: params.origin ?? { x: 0, y: 0 },
  };
}

/** How many pixels around a pixel the distance search looks: one past the radius. */
export function featherObjectReach(params: FeatherObjectParams): number {
  return params.radius + 1;
}

/** The Rust reference of Feather Object: the object with its edge moved in and faded. */
export function featherObjectCpu(input: Surface, params: FeatherObjectParams): Surface {
  const { document, origin } = featherObjectFrame(params, input);
  const out = feather_object_rgba8(
    surfaceBytes(input),
    input.width,
    input.height,
    params.radius,
    params.softness,
    params.fadeCanvasEdges,
    origin.x,
    origin.y,
    document.width,
    document.height,
  );
  return distortedSurface(input, out);
}

/** The host binding of Feather Object: its descriptor, parameter reader and CPU reference. */
export function featherObjectBinding(): EffectBinding<FeatherObjectParams> {
  return {
    descriptor: featherObjectDescriptor(),
    params: featherObjectParams,
    cpu: featherObjectCpu,
    unchanged: (params) => params.radius === 0 && !params.fadeCanvasEdges,
  };
}
