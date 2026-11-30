/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import initWasm from "@openpaint/cpu";
import { Surface } from "@openpaint/document";
import { EffectRegistry, effectMenu } from "@openpaint/extension-api";
import { beforeAll, describe, expect, it } from "vitest";
import {
  builtinEffectBindings,
  FEATHER_OBJECT_ID,
  FEATHER_OBJECT_PARAMS_BYTES,
  FEATHER_OBJECT_WGSL,
  featherObjectBinding,
  featherObjectCpu,
  featherObjectDescriptor,
  featherObjectParams,
  featherObjectSchema,
  featherObjectWeights,
  registerBuiltinEffects,
} from "./index";

beforeAll(async () => {
  const wasmPath = createRequire(import.meta.url).resolve("@openpaint/cpu/opaint_cpu_bg.wasm");
  await initWasm({ module_or_path: await readFile(wasmPath) });
});

/** A transparent `width` x `height` layer with an opaque box of `rgb` over the given columns and rows. */
function box(
  width: number,
  height: number,
  columns: readonly [number, number],
  rows: readonly [number, number],
  rgb: readonly number[],
): Surface {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = rows[0]; y < rows[1]; y++) {
    for (let x = columns[0]; x < columns[1]; x++) data.set([...rgb, 255], (y * width + x) * 4);
  }
  return new Surface(width, height, data);
}

function pixel(surface: Surface, x: number, y: number): number[] {
  const at = (y * surface.width + x) * 4;
  return [...surface.data.slice(at, at + 4)];
}

describe("Feather Object descriptor and schema", () => {
  it("is a configurable Object effect that works in the document's space", () => {
    expect(featherObjectDescriptor()).toMatchObject({
      id: FEATHER_OBJECT_ID,
      label: "effect.featherObject",
      category: "effect",
      submenu: "object",
      configurable: true,
      kind: "gpuImage",
      options: { gpu: { workingSpace: "document", inputAlpha: "straight" } },
    });
  });

  it("has one Radius from 0 to 50 pixels, 4 by default", () => {
    const properties = featherObjectSchema().properties;
    expect(properties).toHaveLength(1);
    expect(properties[0]).toMatchObject({
      kind: "double",
      key: "radius",
      defaultValue: 4,
      min: 0,
      max: 50,
    });
    expect(featherObjectParams({})).toEqual({ radius: 4 });
    expect(featherObjectParams({ radius: 900 })).toEqual({ radius: 50 });
    expect(featherObjectParams({ radius: -1 })).toEqual({ radius: 0 });
  });

  it("is listed in the Object submenu with its dialog ellipsis", () => {
    const registry = new EffectRegistry();
    registerBuiltinEffects(registry, 1);
    const object = effectMenu(registry).submenus.find((group) => group.name === "object");
    expect(object?.items.map((item) => item.title)).toContain("Feather Object...");
  });
});

describe("Feather Object CPU reference", () => {
  it("fades the alpha towards the object's edge and keeps the inside and the colors", () => {
    const input = box(41, 41, [8, 33], [8, 33], [200, 100, 50]);
    const out = featherObjectCpu(input, { radius: 6 });
    const alphas = [8, 9, 10, 12, 15, 20].map((x) => pixel(out, x, 20)[3] ?? 0);
    expect([...alphas].sort((a, b) => a - b)).toEqual(alphas);
    expect(alphas[0]).toBeLessThan(40);
    expect(alphas.at(-1)).toBe(255);
    expect(pixel(out, 8, 20).slice(0, 3)).toEqual([200, 100, 50]);
    expect(pixel(out, 20, 20)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, 3, 20)).toEqual([0, 0, 0, 0]);
  });

  it("fades further in with a larger radius", () => {
    const input = box(61, 61, [10, 51], [10, 51], [9, 9, 9]);
    const narrow = featherObjectCpu(input, { radius: 3 });
    const wide = featherObjectCpu(input, { radius: 12 });
    expect(pixel(wide, 14, 30)[3]).toBeLessThan(pixel(narrow, 14, 30)[3] ?? 0);
    expect(pixel(narrow, 14, 30)[3]).toBeGreaterThan(250);
  });

  it("never raises an alpha", () => {
    const input = box(21, 21, [4, 17], [4, 17], [1, 2, 3]);
    for (let i = 3; i < input.data.length; i += 4) {
      if ((input.data[i] ?? 0) > 0) input.data[i] = ((i * 37) % 255) + 1;
    }
    const out = featherObjectCpu(input, { radius: 4 });
    for (let i = 3; i < input.data.length; i += 4) {
      expect(out.data[i]).toBeLessThanOrEqual(input.data[i] ?? 0);
    }
  });

  it("does not fade where the object runs off the layer", () => {
    const out = featherObjectCpu(box(20, 9, [0, 10], [0, 9], [9, 9, 9]), { radius: 4 });
    expect(pixel(out, 0, 4)[3]).toBe(255);
    expect(pixel(out, 9, 4)[3]).toBeLessThan(60);
  });

  it("leaves the layer as it is at radius 0, and the input untouched", () => {
    const input = box(9, 9, [3, 6], [3, 6], [1, 2, 3]);
    const before = [...input.data];
    expect([...featherObjectCpu(input, { radius: 0 }).data]).toEqual(before);
    featherObjectCpu(input, { radius: 3 });
    expect([...input.data]).toEqual(before);
  });
});

describe("Feather Object plan and shader", () => {
  it("blurs with a Gaussian of half the radius", () => {
    expect([...featherObjectWeights({ radius: 0 })]).toEqual([1]);
    const weights = featherObjectWeights({ radius: 4 });
    expect(weights.length).toBe(2 * Math.ceil(3 * (4 / 2)) + 1);
    expect(weights.reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1, 5);
  });

  it("ships the three stages the engine dispatches and a four-field uniform", () => {
    for (const entry of ["fn blur_h(", "fn blur_v(", "fn fade("]) {
      expect(FEATHER_OBJECT_WGSL).toContain(entry);
    }
    expect(FEATHER_OBJECT_PARAMS_BYTES).toBe(16);
  });
});

describe("Feather Object binding", () => {
  it("runs the CPU reference from its parameters", () => {
    const binding = featherObjectBinding();
    const input = box(31, 31, [4, 27], [4, 27], [5, 5, 5]);
    const out = binding.cpu(input, binding.params({ radius: 5 }));
    expect(pixel(out, 4, 15)[3]).toBeLessThan(60);
    expect(pixel(out, 15, 15)[3]).toBe(255);
  });

  it("reports radius 0 as leaving the layer unchanged, so OK records nothing", () => {
    const binding = featherObjectBinding();
    expect(binding.unchanged?.({ radius: 0 })).toBe(true);
    expect(binding.unchanged?.({ radius: 0.5 })).toBe(false);
  });

  it("is registered among the built-in effects, after Outline Object", () => {
    const ids = builtinEffectBindings(2).map((binding) => binding.descriptor.id);
    expect(ids.at(-3)).toBe(FEATHER_OBJECT_ID);
    expect(ids.at(-4)).toBe("outline-object");
  });
});
