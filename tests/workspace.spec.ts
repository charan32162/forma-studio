import { test, expect, type Page, type Route } from "@playwright/test";
import type { Packet, Snapshot } from "../lib/protocol";

const prompt = (page: Page) =>
  page.getByRole("textbox", { name: "Creative prompt" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const send = async (page: Page, request: string) => {
  await prompt(page).fill(request);
  await prompt(page).press("Enter");
};
const image = {
  id: "artifact1",
  url: "https://media.example.org/art.png",
  mime: "image/png",
};
const final: Snapshot = {
  id: "response1",
  conversation: "conversation1",
  phase: "finished",
  status: "completed",
  stopped: true,
  pending: [],
  text: "Here is the image.",
  media: [image],
};
const running: Snapshot = {
  ...final,
  text: "Working",
  phase: "running",
  stopped: false,
  status: "in_progress",
  media: [],
};
const packet = (value: Snapshot): Packet => ({ type: "snapshot", value });
function reply(route: Route, packets: Packet[]) {
  return route.fulfill({
    contentType: "application/x-ndjson",
    body: packets.map((p) => JSON.stringify(p) + "\n").join(""),
  });
}
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
test.beforeEach(async ({ page, baseURL }) => {
  const r = await page.request.post("/api/auth/login", {
    headers: { origin: new URL(baseURL!).origin, "x-forma": "studio" },
    data: { user: "review-test", password: process.env.TEST_PASS },
  });
  expect(r.status()).toBe(204);
  await page.route("https://media.example.org/**", (r) =>
    r.fulfill({ contentType: "image/png", body: png }),
  );
  await page.goto("/");
  await expect(button(page, "New creation")).toBeEnabled();
});

test("first visit, editable ideas, keyboard controls, missing key, retry and history", async ({
  page,
}) => {
  await expect(button(page, "Send prompt")).toBeDisabled();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_DIR)
    await page.screenshot({
      animations: "disabled",
      path: process.env.CAPTURE_DIR + "/desktop.png",
    });
  await button(page, "Product photography").click();
  await expect(prompt(page)).toHaveValue(/perfume/);
  await prompt(page).press("Shift+Enter");
  await expect(prompt(page)).toHaveValue(/\n/);
  await prompt(page).fill("  ");
  await expect(button(page, "Send prompt")).toBeDisabled();
  await send(page, "Amber flask");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "FAL_KEY",
  );
  await button(page, "Retry").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "FAL_KEY",
  );
  await page.reload();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "FAL_KEY",
  );
  await button(page, "New creation").click();
  await page.getByRole("searchbox").fill("absent");
  await expect(page.getByText("No matching conversations.")).toBeVisible();
  await page.getByRole("searchbox").clear();
  await button(page, "Amber flask").click();
  await button(page, "Manage Amber flask").click();
  await page.getByLabel("Name", { exact: true }).fill("Amber glass");
  await button(page, "Rename").click();
  await button(page, "Manage Amber glass").click();
  await button(page, "Delete").click();
  await button(page, "Delete").click();
  await expect(page.getByRole("heading", { name: /What will/ })).toBeVisible();
});
test("raw route blocks requests from other origins", async ({ request }) => {
  const res = await request.post("/api/agent", {
    headers: { origin: "https://example.org", "x-forma": "studio" },
    data: {},
  });
  expect(res.status()).toBe(403);
});
test("unavailable editing and upload actions stay hidden", async ({ page }) => {
  await expect(page.locator("input[type=file]")).toHaveCount(0);
  await expect(button(page, "Link an image")).toHaveCount(0);
  await expect(button(page, "Add image")).toHaveCount(0);
});
test("a streamed result can be enlarged, downloaded and followed by a fresh text request", async ({
  page,
}) => {
  const requests: unknown[] = [];
  await page.route("**/api/agent", async (route) => {
    requests.push(route.request().postDataJSON());
    await reply(route, [packet(running), packet(final), { type: "done" }]);
  });
  await send(page, "Summer ad");
  await expect(page.getByText("Your image is ready.")).toHaveCount(1);
  await expect(page.getByText("Working")).toHaveCount(0);
  await button(page, "Expand").click();
  await expect(
    page.getByRole("dialog", { name: "Image preview" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const download = page.waitForEvent("download");
  await button(page, "Download").click();
  expect((await download).suggestedFilename()).toMatch(/\.png$/);
  await page.reload();
  await expect(button(page, "Refine")).toHaveCount(0);
  await expect(page.getByText("Your image is ready.")).toBeVisible();
  await send(page, "Add droplets");
  await expect(page.getByText("Your image is ready.")).toHaveCount(2);
  expect(requests[1]).toMatchObject({
    model: "fal-ai/flux/schnell",
    conversation: "conversation1",

    prompt: "Add droplets",
  });
});
test("clarification continues the review but an opaque approval never starts generation", async ({
  page,
}) => {
  const commands: unknown[] = [];
  await page.route("**/api/agent", async (r) => {
    commands.push(r.request().postDataJSON());
    const base = {
      ...running,
      stopped: true,
      phase: "waiting_for_input" as const,
    };
    const value: Snapshot =
      commands.length === 1
        ? {
            ...base,
            pending: [
              {
                type: "fal.input_request",
                id: "q",
                kind: "clarification",
                status: "pending",
                prompt: "One detail",
                questions: [
                  {
                    id: "lighting",
                    text: "Lighting?",
                    multiple: false,
                    allow_text: true,
                    options: [{ id: "warm", label: "Warm" }],
                  },
                ],
              },
            ],
          }
        : commands.length === 2
          ? {
              ...base,
              review: {
                model: "fal-ai/flux/schnell",
                pinned: false,
                reason: "Generation blocked. No approval was sent.",
              },
              pending: [],
            }
          : final;
    await reply(r, [packet(value), { type: "done" }]);
  });
  await send(page, "Make this");
  await button(page, "Continue").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "answer",
  );
  await page.getByLabel("Warm").check();
  await button(page, "Continue").click();
  await expect(page.getByText(/Generation blocked/)).toBeVisible();
  await expect(button(page, "Approve")).toHaveCount(0);
  await expect(button(page, "Download")).toHaveCount(0);
  expect(commands[1]).toMatchObject({
    action: "answer",
    response: "response1",
    input: "q",
    answer: {
      answers: [{ question_id: "lighting", selected_option_ids: ["warm"] }],
    },
  });
  expect(commands).toHaveLength(2);
});
test("a cut stream survives refresh and reconnects by response ID", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/api/agent", async (route) => {
    if (!calls++) return reply(route, [packet(running)]);
    expect(route.request().postDataJSON()).toEqual({
      action: "resume",
      response: "response1",
    });
    await reply(route, [packet(final), { type: "done" }]);
  });
  await send(page, "One photo");
  await expect(button(page, "Reconnect")).toBeVisible();
  await page.reload();
  await button(page, "Reconnect").click();
  await expect(button(page, "Download")).toBeVisible();
  expect(calls).toBe(2);
});
test("an uncertain create retries with the same key and handles insufficient credits", async ({
  page,
}) => {
  const bodies: string[] = [];
  await page.route("**/api/agent", async (route) => {
    bodies.push(route.request().postData()!);
    if (bodies.length === 1) return route.abort();
    return reply(route, [
      {
        type: "error",
        message:
          "Insufficient fal credits. Check your balance before retrying.",
      },
    ]);
  });
  await send(page, "Keep my prompt");
  await button(page, "Retry").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Insufficient fal credits",
  );
  expect(bodies[0]).toEqual(bodies[1]);
});
test("aspect ratio and cost summary", async ({ page }) => {
  await page.route("**/api/cost", (route) =>
    route.fulfill({ json: { usd: 0.0625, priced: 1, unpriced: 2 } }),
  );
  await page.route("**/api/agent", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      ratio: "9:16",
    });
    await reply(route, [packet(final), { type: "done" }]);
  });
  await page.getByLabel("Aspect ratio").selectOption("9:16");
  await send(page, "A story");
  await button(page, "Generation costs").click();
  await expect(page.getByRole("dialog")).toContainText("$0.0625");
  await expect(page.getByRole("dialog")).toContainText("Unpriced requests: 2");
});

test("rapid submissions create one job and cancel waits for acknowledgement", async ({
  page,
}) => {
  const calls: string[] = [];
  let unblock: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  await page.route("**/api/agent", async (route) => {
    const command = route.request().postDataJSON();
    calls.push(command.action);
    if (command.action === "cancel") {
      await reply(route, [
        packet({ ...final, status: "cancelled", text: "", media: [] }),
        { type: "done" },
      ]);
      unblock();
      return;
    }
    await reply(route, [packet(running), { type: "done" }]);
  });
  await prompt(page).fill("One task");
  await page.evaluate(() => {
    const form = document.querySelector("form")!;
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(button(page, "Reconnect")).toBeVisible();
  expect(calls).toEqual(["create"]);
  await page.unroute("**/api/agent");
  await page.route("**/api/agent", async (route) => {
    const command = route.request().postDataJSON();
    calls.push(command.action);
    if (command.action === "cancel") {
      await reply(route, [
        packet({ ...final, status: "cancelled", text: "", media: [] }),
        { type: "done" },
      ]);
      unblock();
    } else {
      await gate;
      await route.abort().catch(() => {});
    }
  });
  await button(page, "Reconnect").click();
  await expect(button(page, "Send prompt")).toHaveCount(0);
  await expect(prompt(page)).toBeDisabled();
  await button(page, "Cancel generation").click();
  await expect(page.getByText(/Cancelled by fal/)).toBeVisible();
  expect(calls).toEqual(["create", "resume", "cancel"]);
});

test("V1 excludes video requests and ignores unsupported output", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/api/agent", (route) => {
    calls++;
    return reply(route, [
      packet({
        ...final,
        media: [
          {
            id: "clip",
            url: "https://media.example.org/clip.webm",
            mime: "video/webm",
          },
        ],
      }),
      { type: "done" },
    ]);
  });
  await send(page, "Make a video");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "still images",
  );
  expect(calls).toBe(0);
  await send(page, "A single still life");
  await expect(page.getByText("Here is the image.")).toBeVisible();
  await expect(page.locator("video, figure")).toHaveCount(0);
  await expect(button(page, "Download")).toHaveCount(0);
});

test("only approved image models appear and edits stay hidden", async ({
  page,
}) => {
  const choice = page.getByLabel("Image model");
  const values = () =>
    choice
      .locator("option")
      .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
  await expect(choice).toHaveValue("fal-ai/flux/schnell");
  expect(await values()).toEqual([
    "fal-ai/flux/schnell",
    "fal-ai/flux/dev",
    "google/nano-banana-2.1",
    "openai/gpt-image-2",
  ]);
  await choice.selectOption("fal-ai/flux/dev");
  await expect(choice).toHaveValue("fal-ai/flux/dev");
  await expect(page.getByText("Manual review", { exact: true })).toBeVisible();
  await send(page, "Generate two images");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "one image at a time",
  );
});

test("phone layout has no horizontal overflow and the drawer works", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_DIR)
    await page.screenshot({
      animations: "disabled",
      path: process.env.CAPTURE_DIR + "/mobile.png",
    });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await button(page, "Open sidebar").click();
  await expect(
    page.getByRole("dialog", { name: "Conversations" }),
  ).toBeVisible();
  await button(page, "Close sidebar").click();
  await button(page, "Social media ad").click();
  await expect(prompt(page)).toHaveValue(/mango/);
});

test("only an explicit paid confirmation submits a verified review", async ({
  page,
}) => {
  const commands: string[] = [];
  await page.route("**/api/agent", (route) => {
    commands.push(route.request().postDataJSON().action);
    return reply(route, [
      packet(
        commands.length === 1
          ? {
              ...final,
              text: "raw agent instructions",
              media: [],
              review: {
                reason: "Check this plan",
                label: "num_images=1",
                pinned: true,
                stage: "start",
                revision: 2,
                model: "fal-ai/flux/schnell",
                token: crypto.randomUUID(),
              },
            }
          : final,
      ),
    ]);
  });
  await send(page, "Warm studio lighting");
  await expect(page.getByText("Requested format")).toBeVisible();
  await expect(page.getByText(/raw agent instructions|num_images/)).toHaveCount(
    0,
  );
  page.once("dialog", (d) => d.dismiss());
  await button(page, "Generate 1 image").click();
  expect(commands).toEqual(["create"]);
  page.once("dialog", (d) => d.accept());
  await button(page, "Generate 1 image").click();
  await expect(button(page, "Download")).toBeVisible();
  expect(commands).toEqual(["create", "confirm"]);
});
test("sign out, sign back in and reopen private workspace", async ({
  page,
}) => {
  await button(page, "Sign out").click();
  await expect(button(page, "Sign in")).toBeVisible();
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: process.env.CAPTURE_DIR + "/login.png" });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(button(page, "Sign in")).toBeInViewport();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByLabel("Reviewer ID").fill("review-test");
  await page.locator("#password").fill(process.env.TEST_PASS!);
  await button(page, "Sign in").click();
  await expect(button(page, "New creation")).toBeEnabled();
});

test("search includes the full brief and a delayed image keeps download visible", async ({
  page,
}) => {
  const brief =
    "A commercial product photo on a dark surface in golden light with a perfume bottle";
  await page.route("**/api/agent", (route) =>
    reply(route, [packet(final), { type: "done" }]),
  );
  await page.route(image.url, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="720"><rect width="720" height="720" fill="gold"/></svg>',
    });
  });
  await send(page, brief);
  await expect(
    page.getByRole("img", { name: "Generated image" }),
  ).toBeVisible();
  await expect(button(page, "Download")).toBeInViewport({ ratio: 0.98 });
  await button(page, "New creation").click();
  await page.getByRole("searchbox").fill(" PERFUME ");
  await button(page, brief.slice(0, 58).trim()).click();
  await expect(page.getByText("Your image is ready.")).toBeVisible();
});
