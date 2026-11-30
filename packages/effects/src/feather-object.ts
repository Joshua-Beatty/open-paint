import { feather_object_rgba8, feather_object_weights } from "@openpaint/cpu";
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
import type { EffectBinding } from "./framework/binding";

export const FEATHER_OBJECT_ID = "feather-object";

/** Parameters of Feather Object. */
export interface FeatherObjectParams {
  /** How far the fade reaches into the object, 0 to 50 pixels (the engine accepts up to 100). */
  readonly radius: number;
}

/** The Feather Object schema: the Radius of the fade. */
export function featherObjectSchema(): PropertySchema {
  return definePropertySchema({
    properties: [
      {
        kind: "double",
        key: "radius",
        label: "property.radius",
        defaultValue: 4,
        min: 0,
        max: 50,
        control: {
          decimalPlaces: 1,
          useExponentialScale: true,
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
export function featherObjectParams(values: PropertyValues): FeatherObjectParams {
  return { radius: numberValue(resolveValues(featherObjectSchema(), values), "radius") };
}

/**
 * The blur kernel both backends use, from the Rust `feather_object_weights`: a Gaussian of
 * σ = radius / 2. Requires the Rust/WASM kernels to be initialized (`initCpu`).
 */
export function featherObjectWeights(params: FeatherObjectParams): Float32Array {
  return feather_object_weights(params.radius);
}

/** The Rust reference of Feather Object: the object with its alpha faded at its edge. */
export function featherObjectCpu(input: Surface, params: FeatherObjectParams): Surface {
  const out = feather_object_rgba8(surfaceBytes(input), input.width, input.height, params.radius);
  return distortedSurface(input, out);
}

/** The host binding of Feather Object: its descriptor, parameter reader and CPU reference. */
export function featherObjectBinding(): EffectBinding<FeatherObjectParams> {
  return {
    descriptor: featherObjectDescriptor(),
    params: featherObjectParams,
    cpu: featherObjectCpu,
    unchanged: (params) => params.radius === 0,
  };
}
