import { expect, type Locator, type Page, test } from "@playwright/test";

/** The history panel's step names, oldest first (UI-FTW-04). */
const LAST_STEP = "ol.app-history-list li:last-child .app-history-name";

/** The engine canvas, without the overlays that sit on top of it. */
const ENGINE_CANVAS = "[data-backend] canvas:not(.app-canvas-overlay)";

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly count: number;
}

/** The screen boxes of the white pixels and of the near-black pixels, from a screenshot. */
async function boxes(page: Page): Promise<{ readonly white: Box; readonly dark: Box }> {
  const png = await page.locator(ENGINE_CANVAS).screenshot();
  return page.evaluate(async (base64) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("no 2D context");
    context.drawImage(bitmap, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const empty = () => ({ left: width, top: height, right: -1, bottom: -1, count: 0 });
    const white = empty();
    const dark = empty();
    const grow = (box: ReturnType<typeof empty>, x: number, y: number) => {
      box.left = Math.min(box.left, x);
      box.top = Math.min(box.top, y);
      box.right = Math.max(box.right, x);
      box.bottom = Math.max(box.bottom, y);
      box.count += 1;
    };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const [r, g, b] = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
        if (r >= 250 && g >= 250 && b >= 250) grow(white, x, y);
        else if (r <= 8 && g <= 8 && b <= 8) grow(dark, x, y);
      }
    }
    return { white, dark };
  }, png.toString("base64"));
}

async function openObjectEffect(page: Page, name: string) {
  await page.getByRole("button", { name: "Effects", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Object/ }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("dialog", { name })).toBeVisible();
}

/** Opens an adjustment's dialog from the menu, lets `setup` change it, and accepts it. */
async function runAdjustment(
  page: Page,
  name: string,
  setup: (dialog: Locator) => Promise<void> = async () => {},
) {
  await page.getByRole("button", { name: "Adjustments", exact: true }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  await setup(dialog);
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(LAST_STEP)).toHaveText(name);
}

/** A new transparent layer with a black rectangle right of and below the image's center. */
async function drawObject(page: Page) {
  await page.keyboard.press("Control+Shift+N");
  await expect(page.locator(LAST_STEP)).toHaveText("New Layer");
  const canvas = await page.locator(ENGINE_CANVAS).boundingBox();
  if (canvas === null) throw new Error("the engine canvas has no box");
  const cx = canvas.x + canvas.width / 2;
  const cy = canvas.y + canvas.height / 2;
  await page.getByRole("radio", { name: "Rectangle Select", exact: true }).click();
  await page.mouse.move(cx + 40, cy + 30);
  await page.mouse.down();
  await page.mouse.move(cx + 140, cy + 110, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(LAST_STEP)).toHaveText("Rectangle Select");
  await page.keyboard.press("Backspace");
  await expect(page.locator(LAST_STEP)).toHaveText("Fill Selection");
  await page.keyboard.press("Control+D");
  await expect(page.locator(LAST_STEP)).toHaveText("Deselect");
}

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.getByRole("radio").first()).toBeVisible();
  await page.locator(".app-canvas-area").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Control+B");
  await expect(page.locator(".app-status-zoom")).toHaveText(/\d+%/);
});

test("Outline Object draws a line around the object on its layer, in the primary color", async ({
  page,
}) => {
  await drawObject(page);
  const before = await boxes(page);
  expect(before.dark.count).toBeGreaterThan(1000);

  await openObjectEffect(page, "Outline Object");
  const dialog = page.getByRole("dialog", { name: "Outline Object" });
  await expect(dialog.getByText("Only draw outline")).toBeVisible();
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(LAST_STEP)).toHaveText("Outline Object");

  await expect(async () => {
    // The black object grew by the line on every side; the primary color is black.
    const after = await boxes(page);
    expect(after.dark.left).toBeLessThan(before.dark.left);
    expect(after.dark.top).toBeLessThan(before.dark.top);
    expect(after.dark.right).toBeGreaterThan(before.dark.right);
    expect(after.dark.bottom).toBeGreaterThan(before.dark.bottom);
    expect(before.dark.left - after.dark.left).toBeLessThanOrEqual(8);
  }).toPass();

  await page.keyboard.press("Control+Z");
  await expect(async () => {
    expect((await boxes(page)).dark).toEqual(before.dark);
  }).toPass();
});

test("Feather Object fades the object's edge and keeps its middle", async ({ page }) => {
  await drawObject(page);
  const before = await boxes(page);

  await openObjectEffect(page, "Feather Object");
  const dialog = page.getByRole("dialog", { name: "Feather Object" });
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(LAST_STEP)).toHaveText("Feather Object");

  await expect(async () => {
    // The fully black area shrank from every side, and most of it is still there.
    const after = await boxes(page);
    expect(after.dark.left).toBeGreaterThan(before.dark.left);
    expect(after.dark.top).toBeGreaterThan(before.dark.top);
    expect(after.dark.right).toBeLessThan(before.dark.right);
    expect(after.dark.bottom).toBeLessThan(before.dark.bottom);
    expect(after.dark.count).toBeGreaterThan(before.dark.count / 2);
  }).toPass();
});

test("Feather Object with Softness 0 cuts the edge in by the radius, in whole pixels", async ({
  page,
}) => {
  await drawObject(page);
  const before = await boxes(page);

  await openObjectEffect(page, "Feather Object");
  const dialog = page.getByRole("dialog", { name: "Feather Object" });
  await expect(dialog.getByText("Also fade at the canvas edges")).toBeVisible();
  const radius = dialog.getByRole("textbox", { name: "Radius" });
  await radius.fill("10");
  await radius.press("Tab");
  const softness = dialog.getByRole("textbox", { name: "Softness" });
  await softness.fill("0");
  await softness.press("Tab");
  await expect(radius).toHaveValue("10");
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(LAST_STEP)).toHaveText("Feather Object");

  await expect(async () => {
    // Ten image pixels are gone from every side, which is at least eight on screen at this zoom.
    const after = await boxes(page);
    expect(after.dark.left - before.dark.left).toBeGreaterThanOrEqual(8);
    expect(after.dark.top - before.dark.top).toBeGreaterThanOrEqual(8);
    expect(before.dark.right - after.dark.right).toBeGreaterThanOrEqual(8);
    expect(before.dark.bottom - after.dark.bottom).toBeGreaterThanOrEqual(8);
    expect(after.dark.left - before.dark.left).toBeLessThanOrEqual(16);
  }).toPass();
});
test("Alpha to Gray shows the layer's transparency, and Gray to Alpha turns brightness into transparency", async ({
  page,
}) => {
  await drawObject(page);
  const before = await boxes(page);

  // Opaque pixels turn white and transparent ones black: the object is the only white left.
  await runAdjustment(page, "Alpha to Gray");
  const objectIsWhite = async () => {
    const shown = await boxes(page);
    expect(Math.abs(shown.white.left - before.dark.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(shown.white.right - before.dark.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(shown.white.top - before.dark.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(shown.white.bottom - before.dark.bottom)).toBeLessThanOrEqual(1);
    expect(shown.dark.count).toBeGreaterThan(before.white.count / 2);
  };
  await expect(objectIsWhite).toPass();

  // The default result is black, opaque where the image is dark: the white object turns
  // transparent and shows the white background, so the picture looks the same.
  await runAdjustment(page, "Gray to Alpha");
  await expect(objectIsWhite).toPass();
  await page.keyboard.press("Control+Z");

  // The white result is opaque where the image is light: the black around the object turns
  // transparent, and nothing black is left.
  await runAdjustment(page, "Gray to Alpha", async (dialog) => {
    await dialog.getByText(/^White, opaque/).click();
    await expect(dialog.getByRole("radio", { name: /^White/ })).toBeChecked();
  });
  await expect(async () => {
    const back = await boxes(page);
    expect(back.dark.count).toBe(0);
    expect(back.white.count).toBeGreaterThanOrEqual(before.white.count + before.dark.count - 8);
  }).toPass();
});

test("Alpha to Gray inverted shows opaque as black", async ({ page }) => {
  await drawObject(page);
  const before = await boxes(page);
  await runAdjustment(page, "Alpha to Gray", async (dialog) => {
    await dialog.getByText("Invert (opaque becomes black)").click();
  });
  await expect(async () => {
    // The black object stays black and the transparent rest turns white: it looks as before.
    const shown = await boxes(page);
    expect(shown.dark).toEqual(before.dark);
  }).toPass();
});
