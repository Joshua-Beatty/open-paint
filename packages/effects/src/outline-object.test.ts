/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import initWasm from "@openpaint/cpu";
import { Surface } from "@openpaint/document";
import { EffectRegistry, effectMenu } from "@openpaint/extension-api";
import { resolveValues } from "@openpaint/properties";
import { beforeAll, describe, expect, it } from "vitest";
import {
  builtinEffectBindings,
  OUTLINE_OBJECT_ID,
  OUTLINE_OBJECT_PARAMS_BYTES,
  OUTLINE_OBJECT_WGSL,
  type OutlineObjectParams,
  outlineObjectBinding,
  outlineObjectCpu,
  outlineObjectDescriptor,
  outlineObjectParams,
  outlineObjectReach,
  outlineObjectSchema,
  outlineObjectSoftness,
  registerBuiltinEffects,
} from "./index";

beforeAll(async () => {
  const wasmPath = createRequire(import.meta.url).resolve("@openpaint/cpu/opaint_cpu_bg.wasm");
  await initWasm({ module_or_path: await readFile(wasmPath) });
});

/** A transparent `size` x `size` layer with an opaque square of `rgb` over `from..to` on both axes. */
function square(size: number, from: number, to: number, rgb: readonly number[]): Surface {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = from; y < to; y++) {
    for (let x = from; x < to; x++) data.set([...rgb, 255], (y * size + x) * 4);
  }
  return new Surface(size, size, data);
}

function pixel(surface: Surface, x: number, y: number): number[] {
  const at = (y * surface.width + x) * 4;
  return [...surface.data.slice(at, at + 4)];
}

const BLACK = { r: 0, g: 0, b: 0, a: 1 };
const DEFAULTS: OutlineObjectParams = { width: 3, softness: 0, color: BLACK, onlyOutline: false };

describe("Outline Object descriptor and schema", () => {
  it("is a configurable Object effect that works in the document's space", () => {
    expect(outlineObjectDescriptor()).toMatchObject({
      id: OUTLINE_OBJECT_ID,
      label: "effect.outlineObject",
      category: "effect",
      submenu: "object",
      configurable: true,
      kind: "gpuImage",
      options: { gpu: { workingSpace: "document", inputAlpha: "straight" } },
    });
  });

  it("lists Width, Softness, Color and Only draw outline with their defaults and ranges", () => {
    const properties = outlineObjectSchema().properties;
    expect(properties.map((property) => property.key)).toEqual([
      "width",
      "softness",
      "color",
      "onlyOutline",
    ]);
    expect(properties[0]).toMatchObject({ kind: "int32", defaultValue: 3, min: 1, max: 50 });
    expect(properties[1]).toMatchObject({ kind: "int32", defaultValue: 0, min: 0, max: 50 });
    expect(properties[2]).toMatchObject({
      kind: "color",
      defaultValue: BLACK,
      alphaMode: "supportsAlpha",
    });
    expect(properties[3]).toMatchObject({
      kind: "boolean",
      defaultValue: false,
      control: { description: "property.onlyDrawOutline" },
    });
  });

  it("opens its dialog with the primary color as the line color", () => {
    const primary = { r: 1, g: 0.25, b: 0, a: 1 };
    const schema = outlineObjectBinding().dialogSchema?.({ primary, secondary: BLACK });
    expect(schema?.properties[2]).toMatchObject({ key: "color", defaultValue: primary });
  });

  it("reads the defaults and clamps out-of-range values", () => {
    expect(resolveValues(outlineObjectSchema(), {})).toMatchObject({ width: 3, softness: 0 });
    expect(outlineObjectParams({ width: 500, softness: -2, onlyOutline: true })).toEqual({
      width: 50,
      softness: 0,
      color: BLACK,
      onlyOutline: true,
    });
    expect(outlineObjectParams({ width: 0 }).width).toBe(1);
    expect(outlineObjectParams({ width: 7, softness: 3 })).toMatchObject({ width: 7, softness: 3 });
  });

  it("is listed in the Object submenu with its dialog ellipsis", () => {
    const registry = new EffectRegistry();
    registerBuiltinEffects(registry, 1);
    const object = effectMenu(registry).submenus.find((group) => group.name === "object");
    expect(object?.items.map((item) => item.title)).toContain("Outline Object...");
  });
});

describe("Outline Object CPU reference", () => {
  it("draws a line of the given width around the object and keeps the object", () => {
    const out = outlineObjectCpu(square(21, 8, 13, [200, 100, 50]), DEFAULTS);
    for (const x of [5, 6, 7]) expect(pixel(out, x, 10)).toEqual([0, 0, 0, 255]);
    expect(pixel(out, 4, 10)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 10, 15)).toEqual([0, 0, 0, 255]);
    expect(pixel(out, 10, 16)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 10, 10)).toEqual([200, 100, 50, 255]);
  });

  it("rounds the line around the object's corners", () => {
    const out = outlineObjectCpu(square(21, 8, 13, [9, 9, 9]), DEFAULTS);
    expect(pixel(out, 6, 6)[3]).toBe(255);
    expect(pixel(out, 5, 5)[3]).toBe(0);
  });

  it("ends a fractional width in a partly covered pixel", () => {
    const out = outlineObjectCpu(square(21, 8, 13, [9, 9, 9]), { ...DEFAULTS, width: 2.5 });
    expect(pixel(out, 6, 10)[3]).toBe(255);
    expect(Math.abs((pixel(out, 5, 10)[3] ?? 0) - 128)).toBeLessThanOrEqual(2);
    expect(pixel(out, 4, 10)[3]).toBe(0);
  });

  it("draws the line in its color and opacity", () => {
    const color = { r: 0, g: 0, b: 1, a: 0.5 };
    const out = outlineObjectCpu(square(9, 3, 6, [255, 255, 255]), {
      ...DEFAULTS,
      width: 2,
      color,
    });
    expect(pixel(out, 2, 4)).toEqual([0, 0, 255, 128]);
    expect(pixel(out, 4, 4)).toEqual([255, 255, 255, 255]);
  });

  it("draws only the line, without what the object covers, when Only draw outline is on", () => {
    const out = outlineObjectCpu(square(9, 3, 6, [255, 255, 255]), {
      ...DEFAULTS,
      width: 2,
      onlyOutline: true,
    });
    expect(pixel(out, 4, 4)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 2, 4)).toEqual([0, 0, 0, 255]);
  });

  it("fades the line outwards with Softness", () => {
    const out = outlineObjectCpu(square(31, 13, 18, [9, 9, 9]), {
      ...DEFAULTS,
      width: 8,
      softness: 8,
      onlyOutline: true,
    });
    const alphas = [5, 7, 9, 11, 12].map((x) => pixel(out, x, 15)[3] ?? 0);
    expect([...alphas].sort((a, b) => a - b)).toEqual(alphas);
    expect(alphas[0]).toBeLessThan(40);
    expect(alphas.at(-1)).toBeGreaterThan(215);
  });

  it("leaves a transparent layer and the input untouched", () => {
    const empty = new Surface(
      4,
      4,
      new Uint8ClampedArray(64).fill(7).map((v, i) => (i % 4 === 3 ? 0 : v)),
    );
    expect([...outlineObjectCpu(empty, DEFAULTS).data]).toEqual([...empty.data]);
    const input = square(9, 3, 6, [1, 2, 3]);
    const before = [...input.data];
    outlineObjectCpu(input, DEFAULTS);
    expect([...input.data]).toEqual(before);
  });
});

describe("Outline Object plan and shader", () => {
  it("searches one pixel past the width, rounded up", () => {
    expect(outlineObjectReach(DEFAULTS)).toBe(4);
    expect(outlineObjectReach({ ...DEFAULTS, width: 6.5 })).toBe(8);
  });

  it("gives the kernels Softness as the part of the width that fades, at most all of it", () => {
    expect(outlineObjectSoftness(DEFAULTS)).toBe(0);
    expect(outlineObjectSoftness({ ...DEFAULTS, width: 8, softness: 2 })).toBe(0.25);
    expect(outlineObjectSoftness({ ...DEFAULTS, width: 8, softness: 50 })).toBe(1);
  });

  it("fades only the outer Softness pixels of the line", () => {
    const params = { ...DEFAULTS, width: 8, softness: 3, onlyOutline: true };
    const out = outlineObjectCpu(square(31, 13, 18, [9, 9, 9]), params);
    // From the object outwards: five solid pixels, then the fade to nothing.
    for (const x of [12, 11, 10, 9, 8]) expect(pixel(out, x, 15)[3]).toBe(255);
    const fade = [7, 6, 5].map((x) => pixel(out, x, 15)[3] ?? 0);
    expect([...fade].sort((a, b) => b - a)).toEqual(fade);
    expect(fade[0]).toBeLessThan(255);
    expect(fade.at(-1)).toBeGreaterThan(0);
    expect(pixel(out, 4, 15)[3]).toBe(0);
  });

  it("ships the three stages the engine dispatches and a twelve-field uniform", () => {
    for (const entry of ["fn seed_columns(", "fn min_rows(", "fn composite("]) {
      expect(OUTLINE_OBJECT_WGSL).toContain(entry);
    }
    expect(OUTLINE_OBJECT_PARAMS_BYTES).toBe(48);
  });
});

describe("Outline Object binding", () => {
  it("runs the CPU reference from its parameters", () => {
    const binding = outlineObjectBinding();
    const out = binding.cpu(square(9, 3, 6, [5, 5, 5]), binding.params({ width: 2 }));
    expect(pixel(out, 2, 4)).toEqual([0, 0, 0, 255]);
  });

  it("is registered among the built-in effects, after the flips", () => {
    const ids = builtinEffectBindings(2).map((binding) => binding.descriptor.id);
    expect(ids.at(-4)).toBe(OUTLINE_OBJECT_ID);
    expect(ids.at(-5)).toBe("flip-vertical");
  });
});
