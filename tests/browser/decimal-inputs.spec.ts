import { test, expect } from "./fixtures";
import { schedule, localDate, addDays, canonical } from "../../src/model";

test("Weight receives focus on load and returning to New entry", async ({
  page,
}) => {
  const weight = page.getByRole("textbox", { name: "Weight", exact: true });
  await expect(weight).toBeFocused();
  await page.keyboard.type("180");
  await page.getByRole("button", { name: "Trends" }).click();
  await page.getByRole("button", { name: "New entry" }).click();
  await expect(weight).toBeFocused();
  await expect(weight).toHaveValue("180");
});

test("saving yesterday refocuses Weight for today, then saving today opens Trends", async ({
  page,
}) => {
  const date = page.getByLabel("Effective date");
  const today = await date.inputValue();
  const weight = page.getByRole("textbox", { name: "Weight", exact: true });
  const submit = page.getByRole("button", { name: "Submit", exact: true });
  await date.fill(addDays(today, -1));
  await weight.fill("180");
  await submit.click();
  await expect(date).toHaveValue(today);
  await expect(weight).toHaveValue("");
  await expect(weight).toBeFocused();
  await page.keyboard.type("181");
  await expect(weight).toHaveValue("181");
  await submit.click();
  await expect(
    page.getByRole("heading", { name: "Trends", exact: true }),
  ).toBeVisible();
});

test("entry decimal points align across precision, integers, mobile, and history edits", async ({
  page,
  request,
}) => {
  const state = await (await request.get("/api/journal")).json();
  state.metrics.push(
    { id: "gut", title: "Gut", kind: "length", schedule: schedule() },
    { id: "steps", title: "Steps", kind: "number", schedule: schedule(true) },
    { id: "fat", title: "Body fat", kind: "percentage", schedule: schedule() },
  );
  expect(
    (
      await request.put("/api/journal", {
        data: { state, expected: state.revision },
      })
    ).ok(),
  ).toBe(true);
  await page.reload();
  for (const [label, value] of [
    ["Weight", "198.2"],
    ["Gut", "38.375"],
    ["Steps", "12345"],
    ["Body fat", "23.55"],
  ])
    await page.getByRole("textbox", { name: label, exact: true }).fill(value);
  async function check(selector: string) {
    const positions = await page.locator(selector).evaluateAll((inputs) =>
      inputs.map((element) => {
        const input = element as HTMLInputElement,
          style = getComputedStyle(input),
          canvas = document.createElement("canvas"),
          context = canvas.getContext("2d")!;
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const text = input.value,
          integer = text.split(/[.,]/)[0],
          bounds = input.getBoundingClientRect();
        return (
          -parseFloat(style.borderRightWidth) -
          parseFloat(style.paddingRight) -
          context.measureText(text).width +
          context.measureText(integer).width
        );
      }),
    );
    expect(positions).toHaveLength(4);
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(1);
  }
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await check(".measurement-input input");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/decimal-inputs-${viewport.width}.png`,
      fullPage: true,
    });
  }
  await page
    .getByRole("combobox", { name: "Gut input unit", exact: true })
    .selectOption("cm");
  await expect(
    page.getByRole("textbox", { name: "Gut", exact: true }),
  ).toHaveValue("97.4725");
  await check(".measurement-input input");
  await page
    .getByRole("combobox", { name: "Weight input unit", exact: true })
    .selectOption("kg");
  await check(".measurement-input input");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Saved 1 entry");
  const saved = (await (await request.get("/api/journal")).json()).entries[0];
  expect(saved.values.weight).toBeCloseTo(canonical(198.2, "lb"));
  expect(saved.values.gut).toBeCloseTo(canonical(38.375, "in"));
  expect(saved.values.steps).toBe(12345);
  expect(saved.values.fat).toBe(23.55);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: /Manage data History/ }).click();
  await page.getByRole("button", { name: localDate(), exact: true }).click();
  await check(".modal .decimal-input");
});
