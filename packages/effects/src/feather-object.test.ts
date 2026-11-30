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
  type FeatherObjectParams,
  featherObjectBinding,
  featherObjectCpu,
  featherObjectDescriptor,
  featherObjectFrame,
  featherObjectParams,
  featherObjectReach,
  featherObjectSchema,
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

function feather(radius: number, softness: number, fadeCanvasEdges = false): FeatherObjectParams {
  return { radius, softness, fadeCanvasEdges, origin: undefined, document: undefined };
}

/** The alphas along the middle row of a feathered 25 px square that starts at x = 8, from its edge in. */
function feathered(radius: number, softness: number): number[] {
  const out = featherObjectCpu(
    box(41, 41, [8, 33], [8, 33], [200, 100, 50]),
    feather(radius, softness),
  );
  return Array.from({ length: 13 }, (_, i) => pixel(out, 8 + i, 20)[3] ?? 0);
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

  it("has Radius and Softness in whole pixels and the canvas-edge checkbox", () => {
    const properties = featherObjectSchema().properties;
    expect(properties.map((property) => property.key)).toEqual([
      "radius",
      "softness",
      "fadeCanvasEdges",
    ]);
    expect(properties[0]).toMatchObject({ kind: "int32", defaultValue: 5, min: 0, max: 50 });
    expect(properties[1]).toMatchObject({ kind: "int32", defaultValue: 5, min: 0, max: 50 });
    expect(properties[2]).toMatchObject({
      kind: "boolean",
      defaultValue: false,
      control: { description: "property.fadeCanvasEdges" },
    });
  });

  it("reads the defaults, clamps out-of-range values and takes the region's place in the document", () => {
    expect(featherObjectParams({})).toEqual(feather(5, 5));
    expect(featherObjectParams({ radius: 900, softness: -3, fadeCanvasEdges: true })).toEqual(
      feather(50, 0, true),
    );
    const document = { width: 800, height: 600 };
    const origin = { x: 10, y: 20 };
    expect(featherObjectParams({}, document, 0, origin)).toMatchObject({ document, origin });
  });

  it("is listed in the Object submenu with its dialog ellipsis", () => {
    const registry = new EffectRegistry();
    registerBuiltinEffects(registry, 1);
    const object = effectMenu(registry).submenus.find((group) => group.name === "object");
    expect(object?.items.map((item) => item.title)).toContain("Feather Object...");
  });
});

describe("Feather Object CPU reference", () => {
  it("fades over the whole radius when Softness equals it, and keeps the inside and the colors", () => {
    const alphas = feathered(6, 6);
    expect([...alphas].sort((a, b) => a - b)).toEqual(alphas);
    expect(alphas[0]).toBeGreaterThan(0);
    expect(alphas[0]).toBeLessThan(16);
    expect(alphas[5]).toBeLessThan(255);
    expect(alphas[6]).toBe(255);
    const out = featherObjectCpu(box(41, 41, [8, 33], [8, 33], [200, 100, 50]), feather(6, 6));
    expect(pixel(out, 8, 20).slice(0, 3)).toEqual([200, 100, 50]);
    expect(pixel(out, 20, 20)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, 3, 20)).toEqual([0, 0, 0, 0]);
  });

  it("cuts exactly the radius off the edge, hard, at Softness 0", () => {
    const alphas = feathered(6, 0);
    expect(alphas.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(alphas[6]).toBe(255);
  });

  it("cuts the first pixels hard and fades only the last Softness pixels of the radius", () => {
    const alphas = feathered(10, 4);
    expect(alphas.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(alphas[6]).toBeGreaterThan(0);
    expect(alphas[6]).toBeLessThan(40);
    expect(alphas[9]).toBeGreaterThan(215);
    expect(alphas[9]).toBeLessThan(255);
    expect(alphas[10]).toBe(255);
  });

  it("treats a Softness past the radius as the radius", () => {
    expect(feathered(6, 50)).toEqual(feathered(6, 6));
  });

  it("never raises an alpha", () => {
    const input = box(21, 21, [4, 17], [4, 17], [1, 2, 3]);
    for (let i = 3; i < input.data.length; i += 4) {
      if ((input.data[i] ?? 0) > 0) input.data[i] = ((i * 37) % 255) + 1;
    }
    const out = featherObjectCpu(input, feather(4, 2));
    for (let i = 3; i < input.data.length; i += 4) {
      expect(out.data[i]).toBeLessThanOrEqual(input.data[i] ?? 0);
    }
  });

  it("does not fade where the object runs off the canvas, unless the checkbox is on", () => {
    const input = box(20, 9, [0, 10], [0, 9], [9, 9, 9]);
    const kept = featherObjectCpu(input, feather(3, 0));
    expect(pixel(kept, 0, 4)[3]).toBe(255);
    expect(pixel(kept, 9, 4)[3]).toBe(0);
    const faded = featherObjectCpu(input, feather(3, 0, true));
    expect(pixel(faded, 0, 4)[3]).toBe(0);
    expect(pixel(faded, 4, 2)[3]).toBe(0);
    expect(pixel(faded, 4, 4)[3]).toBe(255);
  });

  it("counts the canvas edges, not the edges of the region a selection gives it", () => {
    const input = box(20, 9, [0, 10], [0, 9], [9, 9, 9]);
    const inner: FeatherObjectParams = {
      ...feather(3, 0, true),
      origin: { x: 30, y: 0 },
      document: { width: 100, height: 9 },
    };
    const out = featherObjectCpu(input, inner);
    expect(pixel(out, 0, 4)[3]).toBe(255);
    expect(pixel(out, 0, 2)[3]).toBe(0);
  });

  it("leaves the layer as it is at radius 0, and the input untouched", () => {
    const input = box(9, 9, [3, 6], [3, 6], [1, 2, 3]);
    const before = [...input.data];
    expect([...featherObjectCpu(input, feather(0, 5)).data]).toEqual(before);
    featherObjectCpu(input, feather(3, 1));
    expect([...input.data]).toEqual(before);
  });
});

describe("Feather Object plan and shader", () => {
  it("searches one pixel past the radius", () => {
    expect(featherObjectReach(feather(0, 0))).toBe(1);
    expect(featherObjectReach(feather(12, 4))).toBe(13);
  });

  it("runs in the input's own frame when the host gives none", () => {
    expect(featherObjectFrame(feather(1, 1), { width: 7, height: 5 })).toEqual({
      document: { width: 7, height: 5 },
      origin: { x: 0, y: 0 },
    });
  });

  it("ships the three stages the engine dispatches and a twelve-field uniform", () => {
    for (const entry of ["fn seed_columns(", "fn min_rows(", "fn fade("]) {
      expect(FEATHER_OBJECT_WGSL).toContain(entry);
    }
    expect(FEATHER_OBJECT_PARAMS_BYTES).toBe(48);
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

  it("reports radius 0 without canvas edges as unchanged, so OK records nothing", () => {
    const binding = featherObjectBinding();
    expect(binding.unchanged?.(feather(0, 3))).toBe(true);
    expect(binding.unchanged?.(feather(1, 0))).toBe(false);
    expect(binding.unchanged?.(feather(0, 0, true))).toBe(false);
  });

  it("is registered among the built-in effects, after Outline Object", () => {
    const ids = builtinEffectBindings(2).map((binding) => binding.descriptor.id);
    expect(ids.at(-3)).toBe(FEATHER_OBJECT_ID);
    expect(ids.at(-4)).toBe("outline-object");
  });
});
