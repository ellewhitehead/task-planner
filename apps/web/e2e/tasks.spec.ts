import { test, expect, type Page } from "@playwright/test";

/** Signs in through the local stand-in for Cloudflare Access, which shows its page first. */
async function signIn(page: Page, account: string) {
  await page.goto("/");
  await page.getByRole("link", { name: account }).click();
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toBeVisible();
  // Names are saved, so put back any that an earlier test changed.
  const response = await page.request.post("/api/me", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: account },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
}

test("sign in, add and complete a task in a narrow browser", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav).toBeVisible();
  await expect(page.getByText("Reconnecting to shared tasks…")).toHaveCount(0);
  await expect(
    page.getByText("Updating household members and suggestions…"),
  ).toHaveCount(0);
  const outstanding = page.getByRole("heading", {
    name: "Outstanding",
    exact: true,
  });
  const account = page.getByRole("button", { name: "Account", exact: true });
  await expect(outstanding).toBeVisible();
  await expect(
    nav.getByRole("button", { name: "Tasks", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Tasks", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(/Signed in as/)).toHaveCount(0);
  await expect(page.locator("header")).not.toContainText("Demo user 1");
  await expect(
    page.getByRole("button", { name: "Sign out", exact: true }),
  ).toHaveCount(0);

  for (const width of [360, 1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    const header = (await page.locator("header").boundingBox())!;
    expect(header.height).toBeLessThanOrEqual(64);
    const controls = await page.locator("header button").all();
    expect(controls).toHaveLength(4);
    const centres = await Promise.all(
      controls.map(async (button) => {
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        return box.y + box.height / 2;
      }),
    );
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(1);
    expect(
      (await outstanding.boundingBox())!.y - (header.y + header.height),
    ).toBeLessThanOrEqual(20);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }

  await account.focus();
  await account.press("Enter");
  const accountMenu = page.getByRole("group", { name: "Signed-in account" });
  await expect(accountMenu).toContainText("Demo user 1");
  await page.keyboard.press("Tab");
  await expect(
    accountMenu.getByRole("button", { name: "Edit name" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    accountMenu.getByRole("button", { name: "Sign out" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  await expect(accountMenu).toHaveCount(0);
  await account.click();
  await outstanding.click();
  await expect(accountMenu).toHaveCount(0);
  await expect(page.getByLabel("Task name")).toHaveCount(0);
  await expect(page.getByText("Suggested tasks", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(page.getByLabel("Task name")).toBeFocused();
  await expect(
    nav.getByRole("button", { name: "Add task", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("button", { name: "Add task", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Create task", exact: true }),
  ).toBeVisible();

  await page.getByLabel("Task name").fill("Cancelled draft");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add task", exact: true }),
  ).toBeFocused();
  const name = `Check smoke alarm and carefully inspect all of the household equipment ${Date.now()}`;
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(page.getByLabel("Task name")).toHaveValue("");
  await page.getByLabel("Task name").fill(name);
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Outstanding", exact: true }),
  ).toBeVisible();
  const row = page
    .locator(".task-group")
    .getByRole("listitem")
    .filter({ hasText: name });
  const options = row.getByRole("button", {
    name: `Options for ${name}`,
    exact: true,
  });
  await expect(
    row.getByRole("button", { name: "Claim", exact: true }),
  ).toHaveCount(0);
  await expect(options).toHaveAttribute("aria-expanded", "false");
  const height = (await row.boundingBox())!.height;
  await options.focus();
  await options.press("Enter");
  await expect(options).toHaveAttribute("aria-expanded", "true");
  await expect(
    row.getByRole("button", { name: "Claim", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(
    row.getByRole("button", { name: "Claim", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(options).toBeFocused();
  await expect(options).toHaveAttribute("aria-expanded", "false");
  await options.click();
  await page.getByRole("heading", { name: "Outstanding", exact: true }).click();
  await expect(options).toHaveAttribute("aria-expanded", "false");
  await options.click();
  await row.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(row).toContainText("Claimed by Demo user 1");
  expect((await row.boundingBox())!.height).toBe(height);
  await options.click();
  await row.getByRole("button", { name: "Release", exact: true }).click();
  await expect(row).toContainText("Unclaimed");
  expect((await row.boundingBox())!.height).toBe(height);
  await options.click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  await page.keyboard.press("Escape");
  const complete = row.getByRole("button", {
    name: `Complete ${name}`,
    exact: true,
  });
  await complete.focus();
  await complete.click();
  await expect(
    page.getByRole("heading", { name: "Outstanding", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Completed today" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.locator(".completed").getByText(name, { exact: true }),
  ).toBeVisible();
  const completedToday = page
    .locator(".completed")
    .getByRole("listitem")
    .filter({ hasText: name });
  const todayOptions = completedToday.getByRole("button", {
    name: `Options for ${name}`,
  });
  await todayOptions.click();
  await completedToday
    .getByRole("button", { name: "Correct", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(todayOptions).toBeFocused();
  await todayOptions.click();
  await completedToday
    .getByRole("button", { name: "Correct", exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Completion date").fill("2024-01-02");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Outstanding", exact: true }),
  ).toBeFocused();
  await expect(completedToday).toHaveCount(0);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(
    nav.getByRole("button", { name: "History", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Completed and skipped", exact: true }),
  ).toBeVisible();
  const historical = page
    .locator(".completed")
    .getByRole("listitem")
    .filter({ hasText: name });
  await expect(historical).toContainText("2 Jan 2024");
  await historical.getByRole("button", { name: `Options for ${name}` }).click();
  await historical.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(historical).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Completed and skipped", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(row).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  await account.click();
  await accountMenu
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  const chooser = page.getByRole("heading", { name: "Choose a demo account" });
  await expect(chooser).toBeVisible();
  await page.goto("/");
  await expect(chooser).toBeVisible();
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
    await signIn(firstPage, "Demo user 1");
    await signIn(secondPage, "Demo user 2");
    await expect(
      firstPage.getByRole("navigation", { name: "Main navigation" }),
    ).toBeVisible();
    await expect(
      secondPage.getByRole("navigation", { name: "Main navigation" }),
    ).toBeVisible();
    await expect(
      firstPage.getByText("Reconnecting to shared tasks…"),
    ).toHaveCount(0);
    await expect(
      secondPage.getByText("Reconnecting to shared tasks…"),
    ).toHaveCount(0);
    const name = `Shared test task ${Date.now()}`;
    await firstPage
      .getByRole("button", { name: "Add task", exact: true })
      .click();
    await firstPage.getByLabel("Task name").fill(name);
    await firstPage
      .getByLabel("Default responsibility")
      .selectOption({ label: "Demo user 1" });
    await firstPage
      .getByRole("button", { name: "Create task", exact: true })
      .click();
    const firstTask = firstPage
      .locator(".task-group")
      .getByRole("listitem")
      .filter({ hasText: name });
    const secondTask = secondPage
      .locator(".task-group")
      .getByRole("listitem")
      .filter({ hasText: name });
    await expect(secondTask).toContainText("Responsibility: Demo user 1");
    const firstOptions = firstTask.getByRole("button", {
      name: `Options for ${name}`,
    });
    const secondOptions = secondTask.getByRole("button", {
      name: `Options for ${name}`,
    });
    const firstHeight = (await firstTask.boundingBox())!.height;
    const secondHeight = (await secondTask.boundingBox())!.height;
    await firstOptions.click();
    await firstTask.getByRole("button", { name: "Claim", exact: true }).click();
    await expect(secondTask).toContainText("Claimed by Demo user 1");
    await secondOptions.click();
    await secondTask.getByRole("button", { name: "Take over" }).click();
    await expect(firstTask).toContainText("Claimed by Demo user 2");
    expect((await firstTask.boundingBox())!.height).toBe(firstHeight);
    expect((await secondTask.boundingBox())!.height).toBe(secondHeight);
    await firstOptions.click();
    await firstTask
      .getByRole("button", { name: "Release", exact: true })
      .click();
    await expect(secondTask).toContainText("Unclaimed");
    await firstOptions.click();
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
  await signIn(page, "Demo user 1");
  const name = `Recurring task ${Date.now()}`;
  await page.getByRole("button", { name: "Add task", exact: true }).click();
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
  await page.getByRole("button", { name: "Create task", exact: true }).click();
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
  await next.getByRole("button", { name: `Options for ${name}` }).click();
  await next.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(next).toContainText("31 Mar 2024");
  await expect(
    page.locator(".completed").getByRole("listitem").filter({ hasText: name }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "History", exact: true }).click();
  const historical = page
    .locator(".completed")
    .getByRole("listitem")
    .filter({ hasText: name });
  await expect(historical).toHaveCount(2);
  await expect(historical.filter({ hasText: "Skipped" })).toBeVisible();
});

test("configure and use suggestions without creating tasks automatically", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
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
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(
    page.locator(".task-group").getByText(name, { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  await suggestion.getByRole("button", { name: "Use suggestion" }).click();
  await page
    .getByRole("textbox", { name: "Due date", exact: true })
    .fill("2024-01-31");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(
    page.locator(".task-group").getByText(name, { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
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
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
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
      await signIn(page, account);
      await expect(
        page.getByRole("navigation", { name: "Main navigation" }),
      ).toBeVisible();
    }
    await firstPage
      .getByRole("button", { name: "Add task", exact: true })
      .click();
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
    await firstPage.getByRole("button", { name: "Tasks", exact: true }).click();
    await firstPage.route("**/api/suggestions", (route) =>
      route.fulfill({ status: 503, body: "Unavailable" }),
    );
    await firstPage.route("**/api/users", (route) =>
      route.fulfill({ status: 503, body: "Unavailable" }),
    );
    const name = `Task despite library failure ${Date.now()}`;
    await secondPage
      .getByRole("button", { name: "Add task", exact: true })
      .click();
    await secondPage.getByLabel("Task name").fill(name);
    await secondPage
      .getByRole("button", { name: "Create task", exact: true })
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
    await firstPage
      .getByRole("button", { name: "Add task", exact: true })
      .click();
    await firstPage.getByText("Suggested tasks", { exact: true }).click();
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

test("an expired sign-in stops the app and asks for a new one", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  // The token is accepted for 10 seconds after it expires.
  await page.goto("/test-access/login?account=first&lifetime=-6");
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toBeVisible();
  const again = page.getByRole("button", { name: "Sign in again" });
  // Nothing is clicked: the server closes the socket, then refuses the token.
  await expect(again).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("navigation")).toHaveCount(0);
  let sockets = 0;
  page.on("websocket", () => sockets++);
  await page.waitForTimeout(3000);
  expect(sockets).toBe(0);
  await again.click();
  await page.getByRole("link", { name: "Demo user 1" }).click();
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toBeVisible();
});

test("a redirect from Access counts as signed out, and other failures do not", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  // Cloudflare answers with its own sign-in page, on another origin.
  await page.route("**/api/tasks", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 302,
          headers: { location: "https://team.example.test/login" },
        })
      : route.fallback(),
  );
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByLabel("Task name").fill("Never saved");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Sign in again" }),
  ).toBeVisible();
  await page.unroute("**/api/tasks");

  await page.route("**/api/me", (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(page.getByText("The app can’t be reached")).toBeVisible();
  await page.unroute("**/api/me");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toBeVisible();

  await page.goto("/test-access/login?account=service");
  await expect(page.getByText("include an email address")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("heading", { name: "Choose a demo account" }),
  ).toBeVisible();
});

test("a changed name reaches the other browser", async ({
  browser,
  baseURL,
}) => {
  const viewport = { width: 360, height: 800 };
  const first = await browser.newContext({ baseURL, viewport });
  const second = await browser.newContext({ baseURL, viewport });
  try {
    const page = await first.newPage();
    const other = await second.newPage();
    await signIn(page, "Demo user 1");
    await signIn(other, "Demo user 2");
    const task = `Named task ${Date.now()}`;
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.getByLabel("Task name").fill(task);
    await page
      .getByLabel("Default responsibility")
      .selectOption({ label: "Demo user 1" });
    await page
      .getByRole("button", { name: "Create task", exact: true })
      .click();
    const seen = other.getByRole("listitem").filter({ hasText: task });
    await expect(seen).toContainText("Responsibility: Demo user 1");

    const account = page.getByRole("button", { name: "Account", exact: true });
    const menu = page.getByRole("group", { name: "Signed-in account" });
    const input = menu.getByLabel("Your name");
    await account.click();
    await menu.getByRole("button", { name: "Edit name" }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Demo user 1");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
    for (const control of [input, ...(await menu.getByRole("button").all())]) {
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
      expect(box.height).toBeGreaterThanOrEqual(40);
    }

    // Clicking the label or the padding doesn't close the form.
    await menu.getByText("Your name").click();
    await menu.click({ position: { x: 3, y: 3 } });
    await expect(input).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(account).toBeFocused();

    await account.click();
    await menu.getByRole("button", { name: "Edit name" }).click();
    await input.fill("   ");
    await menu.getByRole("button", { name: "Save name" }).click();
    await expect(menu.getByRole("alert")).toHaveText("Enter a name.");
    await page.route("**/api/me", (route) => route.fulfill({ status: 500 }));
    await input.fill("  Robin  ");
    await input.press("Enter");
    await expect(menu.getByRole("alert")).toContainText("went wrong");
    await expect(input).toBeFocused();
    await page.unroute("**/api/me");
    await menu.getByRole("button", { name: "Save name" }).click();
    await expect(menu).toHaveCount(0);
    await expect(account).toBeFocused();

    await expect(seen).toContainText("Responsibility: Robin");
    await account.click();
    await expect(menu).toContainText("Robin");
    await page.reload();
    await account.click();
    await expect(menu).toContainText("Robin");
  } finally {
    await first.close();
    await second.close();
  }
});
