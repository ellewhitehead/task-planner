import { chromium, test, expect, type Page } from "@playwright/test";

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

/** Makes a change directly through the API, as the person signed in on the page. */
async function send(page: Page, path: string, data: object) {
  const response = await page.request.post(`/api${path}`, {
    headers: { origin: new URL(page.url()).origin },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { id: number };
}

function taskRow(page: Page, name: string) {
  return page.getByRole("listitem").filter({ hasText: name });
}

async function chooseOption(page: Page, name: string, option: string) {
  const row = taskRow(page, name);
  await row.getByRole("button", { name: `Options for ${name}` }).click();
  await row.getByRole("button", { name: option, exact: true }).click();
}

test.describe("around midnight", () => {
  test.use({ timezoneId: "Europe/London" });

  test("completing a task just after midnight records the new day", async ({
    page,
  }) => {
    // In summer time, so the date in UTC is still the day before.
    await page.clock.install({ time: new Date("2025-06-30T22:50:00Z") });
    await signIn(page, "Demo user 1");
    const names = ["One click", "With details"].map(
      (name) => `${name} ${Date.now()}`,
    );
    for (const name of names) await send(page, "/tasks", { name });
    for (const name of names) await expect(taskRow(page, name)).toBeVisible();
    // Time passes without running the page's timers.
    await page.clock.pauseAt(new Date("2025-06-30T22:59:30Z"));
    await page.clock.setSystemTime(new Date("2025-06-30T23:00:10Z"));

    await page.getByRole("button", { name: `Complete ${names[0]}` }).click();
    const completed = page.locator(".completed").getByRole("listitem");
    await expect(completed.filter({ hasText: names[0] })).toContainText(
      "Completed 1 Jul 2025",
    );
    await page.clock.setSystemTime(new Date("2025-07-01T23:00:10Z"));
    await chooseOption(page, names[1], "Complete with details");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Completion date")).toHaveValue(
      "2025-07-02",
    );
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(completed.filter({ hasText: names[1] })).toContainText(
      "Completed 2 Jul 2025",
    );
  });
});

test("a dialog can't be left while its change is being saved", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const name = `Slow save ${Date.now()}`;
  await send(page, "/tasks", { name });
  let fail = () => {};
  const held = new Promise<void>((resolve) => (fail = resolve));
  await page.route("**/api/tasks/*/reschedule", async (route) => {
    await held;
    await route.fulfill({ status: 500 });
  });
  await chooseOption(page, name, "Reschedule");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  for (let press = 0; press < 4; press++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(50);
  }
  await expect(dialog).toBeVisible();
  fail();
  await expect(dialog.getByRole("alert")).toContainText("went wrong");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(taskRow(page, name)).toBeVisible();
});

test("focus follows the suggestion editor and hidden suggestions", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const [first, second, third] = ["A", "B", "C"].map(
    (letter) => `Focus ${letter} ${Date.now()}`,
  );
  for (const name of [first, second, third])
    await send(page, "/suggestions", { name });
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  const button = (name: string, action: string) =>
    page
      .locator(".suggestion-list")
      .getByRole("listitem")
      .filter({ hasText: name })
      .getByRole("button", { name: action, exact: true });
  const form = page.getByRole("form", { name: "Edit suggestion" });
  const input = form.getByLabel("Suggestion name");

  await button(second, "Edit").click();
  await expect(input).toBeFocused();
  await expect(input).toBeInViewport();
  await button(third, "Edit").click();
  await expect(input).toHaveValue(third);
  await expect(input).toBeFocused();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(button(third, "Edit")).toBeFocused();
  await button(second, "Edit").click();
  await form.getByRole("button", { name: "Save suggestion" }).click();
  await expect(form).toHaveCount(0);
  await expect(button(second, "Edit")).toBeFocused();

  // A hidden suggestion moves to another list, so its neighbour takes over.
  await button(second, "Hide").click();
  await expect(button(third, "Edit")).toBeFocused();
  await page.route("**/api/suggestions/*", (route) =>
    route.fulfill({ status: 500 }),
  );
  await button(first, "Hide").click();
  await expect(page.getByRole("alert")).toContainText("went wrong");
  await expect(button(first, "Hide")).toBeFocused();

  const add = page.getByRole("button", { name: "Add custom suggestion" });
  await add.click();
  const added = page.getByRole("form", { name: "New suggestion" });
  await expect(added.getByLabel("Suggestion name")).toBeFocused();
  await added.getByRole("button", { name: "Cancel" }).click();
  await expect(add).toBeFocused();
});

test("an undo that the next occurrence prevents says why, until the view is chosen again", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const name = `Blocked undo ${Date.now()}`;
  await send(page, "/tasks", {
    name,
    due_date: "2024-01-01",
    recurrence: { mode: "after_completion", unit: "weeks", interval: 1 },
  });
  await page.getByRole("button", { name: `Complete ${name}` }).click();
  const choose = async (list: string, option: string) => {
    const row = page.locator(list).getByRole("listitem");
    await row
      .getByRole("button", { name: `Options for ${name}`, exact: true })
      .click();
    await row.getByRole("button", { name: option, exact: true }).click();
  };
  await choose(".task-group", "Claim");
  await expect(
    page.locator(".task-group").getByRole("listitem").filter({ hasText: name }),
  ).toContainText("Claimed by");
  const alert = page.getByRole("alert");
  await choose(".completed", "Undo");
  await expect(alert).toContainText("The next occurrence has since been");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(alert).toHaveCount(0);

  // The dialog stays open, with what was entered.
  await choose(".completed", "Correct");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Completion date").fill("2024-01-02");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("The next occurrence");
  await expect(dialog.getByLabel("Completion date")).toHaveValue("2024-01-02");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await choose(".task-group", "Release");
  await choose(".completed", "Undo");
  await expect(page.locator(".completed").getByText(name)).toHaveCount(0);
});

test("errors are readable, and go when the current view is chosen again", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.route("**/api/tasks", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  const input = page.getByLabel("Task name");
  await input.fill("Never saved");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(
    "The app can’t be reached. Check your connection and try again.",
  );
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(alert).toHaveCount(0);
  await expect(input).toHaveValue("Never saved");
});

test("numbers can be cleared and retyped, and years have four digits", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const tooLate = (label: string) =>
    page.getByLabel(label).evaluate((input: HTMLInputElement) => {
      const probe = input.cloneNode() as HTMLInputElement;
      probe.value = "10000-01-01";
      return probe.validity.rangeOverflow;
    });
  const name = `Every few weeks ${Date.now()}`;
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByLabel("Task name").fill(name);
  expect(await tooLate("Due date")).toBe(true);
  await page.getByLabel("Due date").fill("2024-01-01");
  await page
    .getByRole("combobox", { name: "Repeat", exact: true })
    .selectOption("fixed");

  await page.getByText("Suggested tasks", { exact: true }).click();
  await page.getByRole("button", { name: "Add custom suggestion" }).click();
  const editor = page.getByRole("form", { name: "New suggestion" });
  await editor.getByLabel("Suggestion name").fill(name);
  await editor.getByLabel("Suggested repeat").selectOption("fixed");
  const task = page.getByRole("region", { name: "Add task form" });
  for (const form of [editor, task]) {
    const every = form.getByRole("spinbutton", { name: "Every" });
    await every.press("Backspace");
    await expect(every).toHaveValue("");
    await every.pressSequentially("3");
    await expect(every).toHaveValue("3");
  }
  await editor.getByRole("button", { name: "Save suggestion" }).click();
  await expect(
    page.locator(".suggestion-list").getByRole("listitem").filter({
      hasText: name,
    }),
  ).toContainText("Every 3 weeks");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(taskRow(page, name)).toContainText("Every 3 weeks");
  await chooseOption(page, name, "Reschedule");
  expect(await tooLate("New due date")).toBe(true);
});

test("a refusal from Cloudflare isn't mistaken for a sign-in without an email", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const refuse = { status: 403, contentType: "text/html", body: "<h1>No</h1>" };
  await page.route("**/api/users", (route) => route.fulfill(refuse));
  await page.reload();
  await expect(
    page.getByText("Updating household members and suggestions…"),
  ).toBeVisible();
  await expect(page.getByRole("navigation")).toBeVisible();
  await page.route("**/api/me", (route) => route.fulfill(refuse));
  await page.reload();
  await expect(page.getByText("The app can’t be reached")).toBeVisible();
});

test("editing a name moves focus even if selecting text doesn't", async ({
  page,
}) => {
  // Some browsers don't focus a field when its text is selected.
  await page.addInitScript(() => {
    HTMLInputElement.prototype.select = function () {
      this.setSelectionRange(0, this.value.length);
    };
  });
  await signIn(page, "Demo user 1");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Edit name" }).click();
  await expect(page.getByLabel("Your name")).toBeFocused();
});

for (const form of ["Create task", "Save suggestion", "Save"] as const)
  test(`"${form}" keeps focus when it fails, and only sends once`, async ({
    page,
  }) => {
    await signIn(page, "Demo user 1");
    const name = `Retry ${form} ${Date.now()}`;
    let field = page.getByLabel("Task name");
    let returnsTo = page.getByRole("button", { name: "Add task", exact: true });
    let path = "**/api/tasks";
    if (form === "Save") {
      // Overdue before and after, so its row stays in the same list.
      await send(page, "/tasks", { name, due_date: "2024-01-01" });
      await chooseOption(page, name, "Reschedule");
      field = page.getByLabel("New due date");
      await field.fill("2024-01-02");
      returnsTo = page.getByRole("button", { name: `Options for ${name}` });
      path = "**/api/tasks/*/reschedule";
    } else {
      await returnsTo.click();
      if (form === "Save suggestion") {
        await page.getByText("Suggested tasks", { exact: true }).click();
        returnsTo = page.getByRole("button", { name: "Add custom suggestion" });
        await returnsTo.click();
        field = page.getByLabel("Suggestion name");
        path = "**/api/suggestions";
      }
      await field.fill(name);
    }
    let sent = 0;
    let respond = () => {};
    let held = new Promise<void>((resolve) => (respond = resolve));
    await page.route(path, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const fail = ++sent === 1;
      await held;
      return fail ? route.fulfill({ status: 500 }) : route.fallback();
    });
    const button = page.getByRole("button", { name: form, exact: true });
    const colour = () =>
      button.evaluate((element) => getComputedStyle(element).backgroundColor);
    const submitAgain = async () => {
      await page.keyboard.press("Enter");
      await button.dispatchEvent("click");
      await field.evaluate((input: HTMLInputElement) =>
        input.form!.requestSubmit(),
      );
      await page.waitForTimeout(100);
    };

    await button.click();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    expect(await colour()).toBe("rgb(117, 134, 120)");
    await submitAgain();
    expect(sent).toBe(1);
    respond();
    await expect(page.getByRole("alert")).toContainText("went wrong");
    await expect(button).toHaveAttribute("aria-disabled", "false");
    await expect(button).toBeFocused();

    held = new Promise<void>((resolve) => (respond = resolve));
    await page.keyboard.press("Enter");
    await expect.poll(() => sent).toBe(2);
    await submitAgain();
    expect(sent).toBe(2);
    respond();
    await expect(button).toHaveCount(0);
    await expect(returnsTo).toBeFocused();
  });

test("preview and import CSV suggestions without creating tasks", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  await expect(
    page.getByText("Check and sort medicine cupboard", { exact: true }),
  ).toBeVisible();
  await page.getByText("Import suggestions from CSV", { exact: true }).click();
  const name = `CSV test shelf ${Date.now()}`;
  const input = page.getByLabel("CSV file");
  const preview = page.getByRole("region", { name: "Import preview" });
  const header = "name,repeat_mode,repeat_interval,repeat_unit\n";
  await input.setInputFiles({
    name: "suggestions.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`${header}${name},,,\nBroken,fixed,0,months`),
  });
  await expect(preview.getByText(/Line 3: repeat mode/)).toBeVisible();
  await expect(
    preview.getByRole("button", { name: "Import 1 suggestion" }),
  ).toBeDisabled();
  await input.setInputFiles({
    name: "suggestions.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `${header}${name},after_completion,2,months\n${name.toUpperCase()},,,\nCheck and sort medicine cupboard,,,`,
    ),
  });
  await expect(
    preview.getByText("1 ready to add · 2 duplicates to skip"),
  ).toBeVisible();
  await expect(
    preview.getByText("Line 3 · Skip: Repeated in CSV"),
  ).toBeVisible();
  await expect(
    preview.getByText("Line 4 · Skip: Already in library"),
  ).toBeVisible();
  await expect(
    page
      .locator(".suggestion-library > .suggestion-list")
      .getByText(name, { exact: true }),
  ).toHaveCount(0);
  await preview.getByRole("button", { name: "Import 1 suggestion" }).click();
  await expect(
    page.getByText("Added 1 suggestion. Skipped 2 duplicates."),
  ).toBeVisible();
  await expect(input).toBeFocused();
  const addCustom = page.getByRole("button", { name: "Add custom suggestion" });
  await addCustom.click();
  const editor = page.getByRole("form", { name: "New suggestion" });
  await editor.getByLabel("Suggestion name").fill(`${name} manual`);
  await editor.getByRole("button", { name: "Save suggestion" }).click();
  await expect(editor).toHaveCount(0);
  await expect(addCustom).toBeFocused();
  const item = page
    .locator(".suggestion-library > .suggestion-list")
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: "Use suggestion" }).click();
  await expect(page.getByLabel("Task name")).toHaveValue(name);
  await expect(
    page.getByRole("combobox", { name: "Repeat", exact: true }),
  ).toHaveValue("after_completion");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});

test("can be installed as an app", async ({ baseURL }) => {
  // The usual headless build never reports installability errors, and Chromium
  // doesn't install from a private window, so use the full one with a profile.
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    baseURL,
  });
  try {
    const page = await context.newPage();
    await signIn(page, "Demo user 1");
    // Without this, Cloudflare Access would redirect the manifest request.
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
      "crossorigin",
      "use-credentials",
    );
    const browser = await context.newCDPSession(page);
    const manifest = await browser.send("Page.getAppManifest");
    expect(manifest.url).toContain("/assets/manifest.webmanifest");
    expect(manifest.errors).toEqual([]);
    const { installabilityErrors } = await browser.send(
      "Page.getInstallabilityErrors",
    );
    expect(installabilityErrors).toEqual([]);

    const content = JSON.parse(manifest.data!) as {
      icons: { src: string; sizes: string; purpose: string }[];
    };
    expect(content).toMatchObject({
      name: "Household maintenance",
      short_name: "Household",
      display: "standalone",
      start_url: "/",
      scope: "/",
    });
    const { icons } = content;
    expect(icons.map(({ purpose }) => purpose)).toEqual([
      "any",
      "any",
      "maskable",
    ]);
    const touchIcon = await page
      .locator('link[rel="apple-touch-icon"]')
      .getAttribute("href");
    for (const { src, sizes } of [
      ...icons,
      { src: touchIcon!, sizes: "180x180" },
    ]) {
      const actual = await page.evaluate(async (url) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return `${image.naturalWidth}x${image.naturalHeight}`;
      }, src);
      expect(actual, src).toBe(sizes);
    }
  } finally {
    await context.close();
  }
});

test("select multiple suggestions and add them with default due dates", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const one = `Bulk one-off ${Date.now()}`;
  const repeat = `Bulk recurring ${Date.now()}`;
  for (const name of [one, repeat]) {
    const response = await page.request.post("/api/suggestions", {
      headers: { origin: new URL(page.url()).origin },
      data: {
        name,
        ...(name === repeat
          ? { recurrence: { mode: "fixed", unit: "weeks", interval: 1 } }
          : {}),
      },
    });
    expect(response.ok()).toBe(true);
  }
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  await page.getByRole("checkbox", { name: one, exact: true }).check();
  await page.getByRole("checkbox", { name: repeat, exact: true }).check();
  await expect(page.getByText("2 selected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add selected" }).click();
  await expect(page.getByText(/Added 2 tasks/)).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: one, exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("checkbox", { name: repeat, exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(
    page
      .locator(".task-group")
      .filter({ hasText: "No due date" })
      .getByText(one, { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator(".task-group")
      .filter({ hasText: "Due today" })
      .getByText(repeat, { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: `Complete ${one}`, exact: true })
    .click();
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: one, exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("checkbox", { name: repeat, exact: true }),
  ).toBeDisabled();
});

test("select-all indicates partial selection and caps the batch, excluding hidden and already-added suggestions", async ({
  page,
}) => {
  await signIn(page, "Demo user 1");
  const existingName = `Already added select-all ${Date.now()}`;
  const response = await page.request.post("/api/tasks", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: existingName },
  });
  expect(response.ok()).toBe(true);
  const suggestion = (id: number, name: string, enabled = true) => ({
    id,
    name,
    enabled,
    version: 0,
    repeat_mode: null,
    repeat_unit: null,
    repeat_interval: null,
  });
  await page.route("**/api/suggestions", (route) =>
    route.fulfill({
      json: [
        suggestion(1, existingName),
        suggestion(2, "Hidden select-all", false),
        ...Array.from({ length: 501 }, (_, index) =>
          suggestion(index + 3, `Available select-all ${index + 1}`),
        ),
      ],
    }),
  );
  await page.reload();
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  const all = page.getByRole("checkbox", {
    name: "Select first 500 available",
  });
  const first = page.getByRole("checkbox", {
    name: "Available select-all 1",
    exact: true,
  });
  const last = page.getByRole("checkbox", {
    name: "Available select-all 501",
    exact: true,
  });
  await expect(
    page.getByRole("checkbox", { name: existingName, exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("checkbox", { name: "Hidden select-all" }),
  ).toHaveCount(0);
  await first.check();
  await expect(all).toHaveJSProperty("indeterminate", true);
  await all.click();
  await expect(all).toBeChecked();
  await expect(page.getByText("500 selected (maximum 500)")).toBeVisible();
  await expect(last).not.toBeChecked();
  await expect(last).toBeDisabled();
  await all.uncheck();
  await expect(page.getByText("0 selected", { exact: true })).toBeVisible();
  await expect(last).toBeEnabled();
  await page.unroute("**/api/suggestions");
  await page.route("**/api/suggestions", (route) =>
    route.fulfill({
      json: [
        suggestion(1, existingName),
        suggestion(2, "Hidden select-all", false),
        suggestion(3, "Available one"),
        suggestion(4, "Available two"),
      ],
    }),
  );
  await page.reload();
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Suggested tasks", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Select all available" }).check();
  await expect(page.getByText("2 selected", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: existingName, exact: true }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Hidden select-all" }),
  ).toHaveCount(0);
});
