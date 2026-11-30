import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorEditor } from "./ColorEditor";
import { BLACK, type Rgba } from "./color-math";

afterEach(cleanup);

/** The editor over a color held in state, as the Colors panel holds it. */
function Harness({ initial, seen }: { initial: Rgba; seen: (color: Rgba) => void }) {
  const [color, setColor] = useState(initial);
  return (
    <ColorEditor
      color={color}
      onChange={(next) => {
        seen(next);
        setColor(next);
      }}
    />
  );
}

/** Renders the editor with a 100 x 100 px wheel at the page's origin. */
function renderEditor(initial: Rgba) {
  const seen = vi.fn<(color: Rgba) => void>();
  const { container } = render(<Harness initial={initial} seen={seen} />);
  const wheel = screen.getByRole("img", { name: "Color wheel" });
  wheel.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  const nub = container.querySelector<HTMLElement>(".color-wheel-nub:not(.is-other)");
  if (nub === null) throw new Error("no nub");
  const position = () => ({
    x: Number.parseFloat(nub.style.left),
    y: Number.parseFloat(nub.style.top),
  });
  return { wheel, seen, position };
}

describe("ColorEditor keeps the wheel position the color can't hold", () => {
  beforeEach(() => {
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = vi.fn();
    }
  });

  it("moves the nub with the pointer while the color is black", () => {
    const { wheel, seen, position } = renderEditor(BLACK);
    expect(position()).toEqual({ x: 50, y: 50 });

    fireEvent.pointerDown(wheel, { pointerId: 1, clientX: 90, clientY: 50 });
    expect(position().x).toBeCloseTo(90, 6);
    expect(position().y).toBeCloseTo(50, 6);

    fireEvent.pointerMove(wheel, { pointerId: 1, clientX: 50, clientY: 20 });
    expect(position().x).toBeCloseTo(50, 6);
    expect(position().y).toBeCloseTo(20, 6);

    fireEvent.pointerUp(wheel, { pointerId: 1 });
    expect(position().y).toBeCloseTo(20, 6);
    // Every pick is still black: only the wheel position changed.
    for (const [color] of seen.mock.calls) expect(color).toEqual(BLACK);
  });

  it("follows the pointer pixel by pixel at a low value instead of in steps", () => {
    // Value 3 %: the 8-bit color has only a handful of hues and saturations.
    const { wheel, position } = renderEditor({ r: 8, g: 8, b: 8, a: 255 });
    fireEvent.pointerDown(wheel, { pointerId: 1, clientX: 55, clientY: 50 });
    for (let x = 56; x <= 95; x++) {
      const y = 50 + Math.round((x - 55) / 3);
      fireEvent.pointerMove(wheel, { pointerId: 1, clientX: x, clientY: y });
      expect(position().x).toBeCloseTo(x, 6);
      expect(position().y).toBeCloseTo(y, 6);
    }
  });

  it("shows the picked hue and saturation in the sliders while the color is black", () => {
    const { wheel } = renderEditor(BLACK);
    // Straight down from the center, at the rim: hue 90, saturation 100.
    fireEvent.pointerDown(wheel, { pointerId: 1, clientX: 50, clientY: 100 });
    fireEvent.pointerUp(wheel, { pointerId: 1 });

    const hue = screen.getAllByLabelText("Hue").find((element) => element.tagName === "INPUT");
    expect((hue as HTMLInputElement).value).toBe("90");
  });
});
