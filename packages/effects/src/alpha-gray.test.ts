/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import initWasm from "@openpaint/cpu";
import { Surface } from "@openpaint/document";
import { EffectRegistry, effectMenu } from "@openpaint/extension-api";
import { beforeAll, describe, expect, it } from "vitest";
import { ADJUSTMENTS_WGSL } from "./adjustments-wgsl";
import {
  ALPHA_TO_GRAY_ID,
  alphaToGrayBinding,
  alphaToGrayCpu,
  alphaToGrayDescriptor,
  alphaToGrayParams,
  alphaToGrayPlan,
  alphaToGraySchema,
  GRAY_TO_ALPHA_ID,
  grayToAlphaBinding,
  grayToAlphaCpu,
  grayToAlphaDescriptor,
  grayToAlphaParams,
  grayToAlphaPlan,
  grayToAlphaSchema,
  registerBuiltinEffects,
} from "./index";

beforeAll(async () => {
  const wasmPath = createRequire(import.meta.url).resolve("@openpaint/cpu/opaint_cpu_bg.wasm");
  await initWasm({ module_or_path: await readFile(wasmPath) });
});

type Rgba = readonly [number, number, number, number];

function run(pixels: readonly Rgba[], effect: (input: Surface) => Surface): number[][] {
  const input = new Surface(pixels.length, 1, new Uint8ClampedArray(pixels.flat()));
  const out = effect(input);
  return pixels.map((_, i) => [...out.data.slice(i * 4, i * 4 + 4)]);
}

/** Input pixels and the results recorded for them from reference renders, per effect and option. */
const ALPHA_TO_GRAY_SAMPLES: readonly (readonly [Rgba, Rgba, Rgba])[] = [
  [
    [0, 0, 0, 0],
    [0, 0, 0, 255],
    [255, 255, 255, 255],
  ],
  [
    [0, 0, 0, 1],
    [1, 1, 1, 255],
    [254, 254, 254, 255],
  ],
  [
    [0, 0, 0, 255],
    [255, 255, 255, 255],
    [0, 0, 0, 255],
  ],
  [
    [255, 255, 255, 0],
    [0, 0, 0, 255],
    [255, 255, 255, 255],
  ],
  [
    [255, 0, 0, 100],
    [100, 100, 100, 255],
    [155, 155, 155, 255],
  ],
  [
    [128, 128, 128, 100],
    [100, 100, 100, 255],
    [155, 155, 155, 255],
  ],
  [
    [10, 200, 90, 60],
    [60, 60, 60, 255],
    [195, 195, 195, 255],
  ],
  [
    [201, 33, 250, 100],
    [100, 100, 100, 255],
    [155, 155, 155, 255],
  ],
];

const GRAY_TO_ALPHA_SAMPLES: readonly (readonly [Rgba, Rgba, Rgba])[] = [
  [
    [0, 0, 0, 0],
    [0, 0, 0, 255],
    [255, 255, 255, 0],
  ],
  [
    [255, 255, 255, 0],
    [0, 0, 0, 0],
    [255, 255, 255, 255],
  ],
  [
    [0, 0, 0, 255],
    [0, 0, 0, 255],
    [255, 255, 255, 0],
  ],
  [
    [255, 255, 255, 255],
    [0, 0, 0, 0],
    [255, 255, 255, 255],
  ],
  [
    [128, 128, 128, 255],
    [0, 0, 0, 127],
    [255, 255, 255, 128],
  ],
  [
    [128, 128, 128, 128],
    [0, 0, 0, 127],
    [255, 255, 255, 128],
  ],
  [
    [200, 200, 200, 100],
    [0, 0, 0, 55],
    [255, 255, 255, 200],
  ],
  [
    [100, 100, 100, 200],
    [0, 0, 0, 155],
    [255, 255, 255, 100],
  ],
  [
    [1, 1, 1, 255],
    [0, 0, 0, 254],
    [255, 255, 255, 1],
  ],
  [
    [50, 50, 50, 3],
    [0, 0, 0, 205],
    [255, 255, 255, 50],
  ],
  [
    [255, 0, 0, 255],
    [0, 0, 0, 179],
    [255, 255, 255, 76],
  ],
  [
    [0, 255, 0, 255],
    [0, 0, 0, 106],
    [255, 255, 255, 149],
  ],
  [
    [255, 255, 0, 255],
    [0, 0, 0, 30],
    [255, 255, 255, 225],
  ],
  [
    [128, 64, 0, 255],
    [0, 0, 0, 180],
    [255, 255, 255, 75],
  ],
  [
    [10, 200, 0, 255],
    [0, 0, 0, 135],
    [255, 255, 255, 120],
  ],
];

describe("Alpha to Gray and Gray to Alpha descriptors", () => {
  it("are adjustments with a one-option dialog, listed with the ellipsis", () => {
    for (const descriptor of [alphaToGrayDescriptor(), grayToAlphaDescriptor()]) {
      expect(descriptor).toMatchObject({
        category: "adjustment",
        configurable: true,
        kind: "gpuImage",
      });
      expect(descriptor.submenu).toBeUndefined();
      expect(descriptor.schema.properties).toHaveLength(1);
    }
    const registry = new EffectRegistry();
    registerBuiltinEffects(registry, 1);
    const titles = effectMenu(registry, "adjustment").items.map((item) => item.title);
    expect(titles).toContain("Alpha to Gray...");
    expect(titles).toContain("Gray to Alpha...");
    expect(registry.get(ALPHA_TO_GRAY_ID)?.label).toBe("effect.alphaToGray");
    expect(registry.get(GRAY_TO_ALPHA_ID)?.label).toBe("effect.grayToAlpha");
  });

  it("default to not inverted and to a black result", () => {
    expect(alphaToGraySchema().properties[0]).toMatchObject({
      kind: "boolean",
      key: "invert",
      defaultValue: false,
    });
    expect(grayToAlphaSchema().properties[0]).toMatchObject({
      kind: "choice",
      key: "color",
      defaultValue: "black",
    });
    expect(alphaToGrayParams({})).toEqual({ invert: false });
    expect(alphaToGrayParams({ invert: true })).toEqual({ invert: true });
    expect(grayToAlphaParams({})).toEqual({ color: "black" });
    expect(grayToAlphaParams({ color: "white" })).toEqual({ color: "white" });
    expect(grayToAlphaParams({ color: "purple" })).toEqual({ color: "black" });
  });
});

describe("Alpha to Gray CPU reference", () => {
  const inputs = ALPHA_TO_GRAY_SAMPLES.map(([input]) => input);

  it("writes the alpha as an opaque gray and drops the color", () => {
    expect(run(inputs, (input) => alphaToGrayCpu(input, { invert: false }))).toEqual(
      ALPHA_TO_GRAY_SAMPLES.map(([, plain]) => [...plain]),
    );
  });

  it("writes 255 minus the alpha when inverted", () => {
    expect(run(inputs, (input) => alphaToGrayCpu(input, { invert: true }))).toEqual(
      ALPHA_TO_GRAY_SAMPLES.map(([, , inverted]) => [...inverted]),
    );
  });
});

describe("Gray to Alpha CPU reference", () => {
  const inputs = GRAY_TO_ALPHA_SAMPLES.map(([input]) => input);

  it("makes black that is opaque where the image was dark, whatever its alpha was", () => {
    expect(run(inputs, (input) => grayToAlphaCpu(input, { color: "black" }))).toEqual(
      GRAY_TO_ALPHA_SAMPLES.map(([, black]) => [...black]),
    );
  });

  it("makes white that is opaque where the image was light", () => {
    expect(run(inputs, (input) => grayToAlphaCpu(input, { color: "white" }))).toEqual(
      GRAY_TO_ALPHA_SAMPLES.map(([, , white]) => [...white]),
    );
  });

  it("leaves the input untouched", () => {
    const input = new Surface(1, 1, new Uint8ClampedArray([9, 8, 7, 6]));
    grayToAlphaCpu(input, { color: "black" });
    alphaToGrayCpu(input, { invert: true });
    expect([...input.data]).toEqual([9, 8, 7, 6]);
  });
});

describe("Alpha to Gray and Gray to Alpha on the GPU and in the registry", () => {
  it("map each option to its own op of the shared adjustment shader", () => {
    expect(alphaToGrayPlan({ invert: false }).op).toBe(13);
    expect(alphaToGrayPlan({ invert: true }).op).toBe(15);
    expect(grayToAlphaPlan({ color: "black" }).op).toBe(14);
    expect(grayToAlphaPlan({ color: "white" }).op).toBe(16);
    for (const op of [13, 14, 15, 16]) expect(ADJUSTMENTS_WGSL).toContain(`p.op == ${op}u`);
  });

  it("run the CPU reference from their bindings", () => {
    const input = new Surface(1, 1, new Uint8ClampedArray([255, 0, 0, 100]));
    const gray = alphaToGrayBinding();
    expect([...gray.cpu(input, gray.params({})).data]).toEqual([100, 100, 100, 255]);
    const alpha = grayToAlphaBinding();
    expect([...alpha.cpu(input, alpha.params({ color: "white" })).data]).toEqual([
      255, 255, 255, 76,
    ]);
  });
});
