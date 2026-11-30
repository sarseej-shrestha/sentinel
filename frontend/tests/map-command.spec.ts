import { expect, test } from "@playwright/test";

test("chat map command runs once, and source inspection recovers explicitly", async ({
  page,
  context,
}) => {
  test.setTimeout(100_000);
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(path);
  });
  const supplier = "/api/map/record/supplier/S2";
  const warehouse = "/api/map/record/warehouse/W2";
  const count = (path: string) =>
    requests.filter((entry) => entry === path).length;
  await page.route("**/api/chat", (route) =>
    route.fulfill({
      json: {
        model: "test",
        answer: "Choose a map source.",
        citations: [],
        actions: [
          {
            kind: "inspect_map",
            label: "Inspect S2 on map",
            record: { kind: "supplier", record_id: "S2" },
          },
        ],
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Ask Sentinel" }).click();
  await page.getByRole("textbox", { name: "Message" }).fill("Show Supplier B");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Inspect S2 on map" }).click();
  const details = page.getByText("Source record fields", { exact: true });
  const inspect = page.getByRole("button", { name: "Inspect source" });
  await expect(details).toBeVisible();
  expect(count(supplier)).toBe(1);
  const beforeIdle = requests.length;
  await page.waitForTimeout(30_000);
  expect(requests.slice(beforeIdle)).toEqual([]);
  await context.setOffline(true);
  try {
    const beforeOffline = requests.length;
    await inspect.click();
    await expect(page.getByRole("alert")).toContainText("could not be reached");
    await expect(details).toBeHidden();
    await page.waitForTimeout(30_000);
    expect(requests.slice(beforeOffline)).toEqual([supplier]);
  } finally {
    await context.setOffline(false);
  }
  await inspect.click();
  await expect(details).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(count(supplier)).toBe(3);

  let release!: () => void;
  await page.route("**/api/map/record/supplier/S2", async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue().catch(() => {});
  });
  const pending = page.waitForRequest((request) =>
    request.url().endsWith(supplier),
  );
  await inspect.click();
  await pending;
  await page
    .getByRole("button", { name: /Select and drag warehouse Warehouse 2/ })
    .click();
  await expect(details).toBeHidden();
  await inspect.click();
  await expect(details).toBeVisible();
  const record = await page.locator(".map-record").textContent();
  release();
  await page.unrouteAll({ behavior: "wait" });
  await expect(page.locator(".map-record")).toHaveText(record ?? "");
  expect(count(warehouse)).toBe(1);
  await page.getByRole("button", { name: "Analyze", exact: true }).click();
  await page
    .getByRole("button", { name: "Supply Chain Map", exact: true })
    .click();
  await expect(page.locator(".map-node")).toHaveCount(5);
  await expect(details).toBeHidden();
  expect(count(supplier)).toBe(4);
  console.log(
    "30s online idle: 0 API requests. 30s disconnected: 1 explicit S2 request, 0 repeats.",
  );
});
