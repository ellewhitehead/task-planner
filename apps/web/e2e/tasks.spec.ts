import { test, expect } from "@playwright/test";
test("sign in, add and complete a task in a narrow browser", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("link", { name: "Demo user 1" }).click();
  await expect(
    page.getByRole("heading", { name: "Tasks", exact: true }),
  ).toBeVisible();
  const name = `Check smoke alarm ${Date.now()}`;
  await page.getByLabel("Task name").fill(name);
  await page.getByRole("button", { name: "Add task" }).click();
  await page.getByRole("button", { name: `Complete ${name}` }).click();
  await page.reload();
  await expect(
    page.locator(".completed").getByText(name, { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
});

test("two browsers see task changes without refreshing", async ({
  browser,
  baseURL,
}) => {
  const first = await browser.newContext({ baseURL });
  const second = await browser.newContext({ baseURL });
  try {
    const firstPage = await first.newPage();
    const secondPage = await second.newPage();
    await firstPage.goto("/");
    await firstPage.getByRole("link", { name: "Sign in" }).click();
    await firstPage.getByRole("link", { name: "Demo user 1" }).click();
    await secondPage.goto("/");
    await secondPage.getByRole("link", { name: "Sign in" }).click();
    await secondPage.getByRole("link", { name: "Demo user 2" }).click();
    await expect(firstPage.getByText("Signed in as Demo user 1")).toBeVisible();
    await expect(
      secondPage.getByText("Signed in as Demo user 2"),
    ).toBeVisible();
    await expect(
      firstPage.getByText("Reconnecting to shared tasks…"),
    ).toHaveCount(0);
    await expect(
      secondPage.getByText("Reconnecting to shared tasks…"),
    ).toHaveCount(0);
    const name = `Shared test task ${Date.now()}`;
    await firstPage.getByLabel("Task name").fill(name);
    await firstPage
      .getByLabel("Default responsibility")
      .selectOption({ label: "Demo user 1" });
    await firstPage.getByRole("button", { name: "Add task" }).click();
    const firstTask = firstPage
      .locator(".task-group")
      .getByRole("listitem")
      .filter({ hasText: name });
    const secondTask = secondPage
      .locator(".task-group")
      .getByRole("listitem")
      .filter({ hasText: name });
    await expect(secondTask).toContainText("Responsibility: Demo user 1");
    await firstTask.getByRole("button", { name: "Claim", exact: true }).click();
    await expect(secondTask).toContainText("Claimed by Demo user 1");
    await secondTask.getByRole("button", { name: "Take over" }).click();
    await expect(firstTask).toContainText("Claimed by Demo user 2");
    await firstTask
      .getByRole("button", { name: "Release", exact: true })
      .click();
    await expect(
      secondTask.getByRole("button", { name: "Claim", exact: true }),
    ).toBeVisible();
    await firstTask.getByRole("button", { name: "Claim", exact: true }).click();
    await expect(secondTask).toContainText("Claimed by Demo user 1");
    await secondPage
      .getByRole("button", { name: `Complete ${name}`, exact: true })
      .click();
    const completed = firstPage
      .locator(".completed")
      .getByRole("listitem")
      .filter({ hasText: name });
    await expect(completed).toContainText("Demo user 2");
  } finally {
    await first.close();
    await second.close();
  }
});

test("create a recurring task, complete it and see the next occurrence and history", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("link", { name: "Demo user 1" }).click();
  const name = `Recurring task ${Date.now()}`;
  await page.getByLabel("Task name").fill(name);
  await page
    .getByRole("combobox", { name: "Repeat", exact: true })
    .selectOption("fixed");
  await page
    .getByRole("textbox", { name: "Due date", exact: true })
    .fill("2024-01-31");
  await page
    .getByRole("combobox", { name: "Period", exact: true })
    .selectOption("months");
  await page.getByRole("button", { name: "Add task" }).click();
  await page
    .getByRole("button", { name: `Complete ${name}`, exact: true })
    .click();
  await expect(
    page.locator(".completed").getByText(name, { exact: true }),
  ).toBeVisible();
  const next = page
    .locator(".task-group")
    .getByRole("listitem")
    .filter({ hasText: name });
  await expect(next).toContainText("29 Feb 2024");
  await expect(
    page.locator(".completed").getByRole("listitem").filter({ hasText: name }),
  ).toContainText("Demo user 1");
});

test("configure and use suggestions without creating tasks automatically", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("link", { name: "Demo user 1" }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  const name = `Custom suggestion ${Date.now()}`;
  await page.getByRole("button", { name: "Add custom suggestion" }).click();
  const editor = page.getByRole("form", { name: "New suggestion" });
  await editor.getByLabel("Suggestion name").fill(name);
  await editor.getByLabel("Suggested repeat").selectOption("fixed");
  await editor.getByLabel("Period").selectOption("months");
  await editor.getByRole("button", { name: "Save suggestion" }).click();
  const suggestion = page
    .locator(".suggestion-list")
    .getByRole("listitem")
    .filter({ hasText: name });
  await expect(suggestion).toBeVisible();
  await suggestion.getByRole("button", { name: "Use suggestion" }).click();
  await expect(page.getByLabel("Task name")).toHaveValue(name);
  await expect(
    page.getByRole("combobox", { name: "Repeat", exact: true }),
  ).toHaveValue("fixed");
  await expect(
    page.locator(".task-group").getByText(name, { exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "Due date", exact: true })
    .fill("2024-01-31");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(
    page.locator(".task-group").getByText(name, { exact: true }),
  ).toBeVisible();
  await suggestion.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(suggestion).not.toBeVisible();
  await page.getByText(/Hidden suggestions/).click();
  await expect(suggestion).toBeVisible();
  await suggestion.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(
    suggestion.getByRole("button", { name: "Use suggestion" }),
  ).toBeVisible();
  await suggestion.getByRole("button", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("form", { name: "Edit suggestion" });
  await edit.getByLabel("Suggestion name").fill(name + " revised");
  await edit.getByRole("button", { name: "Save suggestion" }).click();
  await expect(
    page
      .locator(".suggestion-list")
      .getByText(name + " revised", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".task-group").getByText(name, { exact: true }),
  ).toBeVisible();
});

test("shared tasks refresh independently when optional household data is unavailable", async ({
  browser,
  baseURL,
}) => {
  const first = await browser.newContext({ baseURL });
  const second = await browser.newContext({ baseURL });
  try {
    const firstPage = await first.newPage();
    const secondPage = await second.newPage();
    for (const [page, account] of [
      [firstPage, "Demo user 1"],
      [secondPage, "Demo user 2"],
    ] as const) {
      await page.goto("/");
      await page.getByRole("link", { name: "Sign in" }).click();
      await page.getByRole("link", { name: account }).click();
      await expect(page.getByText(`Signed in as ${account}`)).toBeVisible();
    }
    await firstPage.getByText("Suggested tasks", { exact: true }).click();
    const previousSuggestion = firstPage
      .locator(".suggestion-list strong")
      .first();
    await expect(previousSuggestion).toBeVisible();
    const previousName = await previousSuggestion.innerText();
    const responsibility = firstPage.getByLabel("Default responsibility");
    await expect(
      responsibility.getByRole("option", { name: "Demo user 1" }),
    ).toBeAttached();
    await expect(
      firstPage.getByText("Reconnecting to shared tasks…"),
    ).toHaveCount(0);
    await firstPage.route("**/api/suggestions", (route) =>
      route.fulfill({ status: 503, body: "Unavailable" }),
    );
    await firstPage.route("**/api/users", (route) =>
      route.fulfill({ status: 503, body: "Unavailable" }),
    );
    const name = `Task despite library failure ${Date.now()}`;
    await secondPage.getByLabel("Task name").fill(name);
    await secondPage
      .getByRole("button", { name: "Add task", exact: true })
      .click();
    await expect(
      firstPage.locator(".task-group").getByText(name, { exact: true }),
    ).toBeVisible();
    await expect(
      firstPage.getByText("Updating household members and suggestions…"),
    ).toBeVisible();
    await expect(
      firstPage.getByText("Reconnecting to shared tasks…"),
    ).toHaveCount(0);
    await expect(previousSuggestion).toHaveText(previousName);
    await expect(
      responsibility.getByRole("option", { name: "Demo user 1" }),
    ).toBeAttached();
    await firstPage.unroute("**/api/suggestions");
    await firstPage.unroute("**/api/users");
    await expect(
      firstPage.getByText("Updating household members and suggestions…"),
    ).toHaveCount(0);
  } finally {
    await first.close();
    await second.close();
  }
});
