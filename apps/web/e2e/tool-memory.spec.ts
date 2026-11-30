import { expect, type Page, test } from "@playwright/test";

/** The Settings checkbox that keeps the toolbar between sessions (owner request: off by default). */
const REMEMBER_SETTING = "Remember tool options, colors and the active tool";

function toolRadio(page: Page, name: string) {
  return page.locator(".app-sidebar-left").getByRole("radio", { name, exact: true });
}

async function selectTool(page: Page, name: string): Promise<void> {
  await toolRadio(page, name).click();
  await expect(toolRadio(page, name)).toBeChecked();
}

/** Turns remembering the toolbar on or off in Settings > Tools. */
async function setRemember(page: Page, on: boolean): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("option", { name: "Tools" }).click();
  const box = dialog.getByRole("checkbox", { name: REMEMBER_SETTING });
  await expect(box).toBeChecked({ checked: !on });
  // The checkbox's label covers its input, so the label takes the click, as it does for a user.
  await dialog.locator("label.react-aria-Checkbox", { hasText: REMEMBER_SETTING }).click();
  await expect(box).toBeChecked({ checked: on });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

/** Reloads once the batched settings writes have reached storage (500 ms, SET-STO-01). */
async function reloadLater(page: Page): Promise<void> {
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(toolRadio(page, "Paintbrush")).toBeVisible();
}

test("the toolbar starts from the defaults in each session unless Settings says to remember it", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(toolRadio(page, "Paintbrush")).toBeChecked();

  // Off by default: the tool used last is not there after a reload.
  await selectTool(page, "Eraser");
  await reloadLater(page);
  await expect(toolRadio(page, "Paintbrush")).toBeChecked();

  // On: the session continues with the tool used last, starting with the one active now.
  await selectTool(page, "Pencil");
  await setRemember(page, true);
  await reloadLater(page);
  await expect(toolRadio(page, "Pencil")).toBeChecked();
  await selectTool(page, "Eraser");
  await reloadLater(page);
  await expect(toolRadio(page, "Eraser")).toBeChecked();

  // Off again: the stored toolbar is dropped.
  await setRemember(page, false);
  await expect(toolRadio(page, "Eraser")).toBeChecked();
  await reloadLater(page);
  await expect(toolRadio(page, "Paintbrush")).toBeChecked();
});
