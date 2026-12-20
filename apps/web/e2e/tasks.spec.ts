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
  await page.getByLabel("Repeat", { exact: true }).selectOption("fixed");
  await page.getByLabel("Due date").fill("2024-01-31");
  await page.getByLabel("Period").selectOption("months");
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
