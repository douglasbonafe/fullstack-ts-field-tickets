import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email").fill("demo@example.com");
  await page.getByLabel("Password").fill("demo-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
}

test("login -> create ticket -> triage suggestion -> apply -> change status", async ({ page }) => {
  await signIn(page);

  // Create a ticket (lands on its detail page).
  const title = `Checkout outage ${Date.now()}`;
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Description").fill("Customers see a 500 error at checkout. Orders are failing since 09:10.");
  await page.getByRole("button", { name: "Create ticket" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
  await expect(page.getByTestId("ticket-priority")).toHaveText("untriaged");

  // Ask for a triage suggestion: loading state, then the structured result.
  await page.getByRole("button", { name: "Suggest triage" }).click();
  await expect(page.getByRole("button", { name: "Asking the model…" })).toBeDisabled();
  const suggestion = page.getByTestId("triage-suggestion");
  await expect(suggestion).toBeVisible();
  await expect(suggestion).toContainText("bug");
  await expect(suggestion).toContainText("urgent");
  await expect(suggestion).toContainText("fake-triage-1 · prompt triage-v1 · 1 attempt(s)");

  // Nothing changes until the agent applies it.
  await expect(page.getByTestId("ticket-priority")).toHaveText("untriaged");
  await page.getByRole("button", { name: "Apply suggestion" }).click();
  await expect(page.getByTestId("ticket-priority")).toHaveText("urgent");
  await expect(page.getByTestId("ticket-category")).toHaveText("bug");

  // Change status; it persists across a reload.
  await page.getByLabel("Status", { exact: true }).selectOption("in_progress");
  await expect(page.getByTestId("status-badge")).toHaveText("In progress");
  await page.reload();
  await expect(page.getByTestId("status-badge")).toHaveText("In progress");
  await expect(page.getByTestId("ticket-priority")).toHaveText("urgent");

  // The run is in the history.
  await page.getByText(/Run history \(1\)/).click();
  await expect(page.getByRole("table", { name: "Triage runs for this ticket" })).toContainText("succeeded");

  // And the list shows the new status, filterable.
  await page.getByRole("link", { name: "← All tickets" }).click();
  await page.getByLabel("Status").selectOption("in_progress");
  await expect(page.getByRole("link", { name: title })).toBeVisible();
});

test("create form blocks invalid input with accessible errors", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Create ticket" }).click();
  await expect(page.getByLabel("Title")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Title must be at least 5 characters")).toBeVisible();
  await expect(page.getByText("Description must be at least 10 characters")).toBeVisible();
});

test("wrong password shows an error and stays on the login page", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Password").fill("wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("Invalid email or password");
  await expect(page).toHaveURL(/\/login$/);
});
