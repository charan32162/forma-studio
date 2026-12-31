import { test, expect } from "@playwright/test";
import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { encodePassword } from "../lib/server/password";
import { DatabaseSync } from "node:sqlite";
test.use({ trace: "off" });
for (const normal of [true, false])
  test(
    (normal ? "regular reviewer" : "local recovery") +
      " handles both checkpoints without duplicate writes",
    async ({ page }) => {
      test.setTimeout(65000);
      const dir = mkdtempSync(join(tmpdir(), "forma-route-")),
        password = randomUUID();
      const url = "http://127.0.0.1:3196";
      const child = fork(
        createRequire(import.meta.url).resolve("next/dist/bin/next"),
        ["start", "-H", "127.0.0.1", "-p", "3196"],
        {
          execArgv: [
            "--experimental-strip-types",
            "--import",
            new URL("./fal-fixture.mts", import.meta.url).href,
          ],
          env: {
            ...process.env,
            FORMA_DATA_DIR: dir,
            FORMA_ORIGIN: "",
            FORMA_REVIEWER_LOGIN: "test",
            FORMA_REVIEWER_HASH: await encodePassword(password),
            FORMA_REVIEWER_PASSWORD: "",
            FAL_KEY: "offline-transport-fixture",
            FORMA_DAILY_LIMIT: "1",
            FORMA_SUPERVISED: normal ? "0" : "1",
            FORMA_RECOVER_ONLY: normal ? "0" : "1",
            FORMA_LOCAL_COST_REVIEW: normal ? "" : "visible-single",
            NEXT_TELEMETRY_DISABLED: "1",
          },
        },
      );
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      try {
        await expect
          .poll(
            async () => {
              if (child.exitCode !== null) throw Error("Fixture exited");
              return fetch(url)
                .then(async (r) => {
                  await r.text();
                  return r.ok;
                })
                .catch(() => false);
            },
            { timeout: 25000 },
          )
          .toBe(true);
        const auth = await page.request.post(url + "/api/auth/login", {
          headers: { origin: url, "x-forma": "studio" },
          data: { user: "test", password },
        });
        expect(auth.status()).toBe(204);
        await page.route("https://fixture.invalid/**", (r) =>
          r.fulfill({
            contentType: "image/png",
            body: Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
              "base64",
            ),
          }),
        );
        await page.goto(url);
        const start = normal
          ? [
              "POST responses",
              "PATCH agent/settings/conversations/c",
              "POST agent/plans/p/run",
            ]
          : [];
        if (normal) {
          await expect(button("New creation")).toBeEnabled();
          await page.evaluate(() => document.fonts.ready);
          if (process.env.CAPTURE_DIR)
            await page.screenshot({
              animations: "disabled",
              path: process.env.CAPTURE_DIR + "/reviewer.png",
            });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.getByLabel("Creative prompt").fill("An amber vase");
          await button("Send prompt").click();
          page.once("dialog", (d) => d.accept());
          await button("Generate 1 image").click();
        } else await button("Check existing approval").click();
        await expect(button("Approve 1 image")).toBeVisible();
        const writes = () =>
          readFileSync(resolve(dir, "calls.txt"), "utf8")
            .trim()
            .split("\n")
            .filter((s) => !s.startsWith("GET "));
        expect(writes()).toEqual(start);
        page.once("dialog", (d) => d.accept());
        await button("Approve 1 image").click();
        await expect(page.getByText(/Approval submitted/)).toBeVisible();
        await expect(button("Approve 1 image")).toHaveCount(0);
        await page.reload();
        await button("Check generation status").click();
        await expect(button("Check generation status")).toBeEnabled();
        await expect(button("Approve 1 image")).toHaveCount(0);
        writeFileSync(join(dir, "cost"), "yes");
        await button("Check generation status").click();
        await expect(page.getByText(/Generation cost approval/)).toBeVisible();
        await expect(page.getByRole("note")).toContainText(
          "complete approval-group membership or final image parameters",
        );
        await expect(button("Approve 1 image")).toHaveCount(0);
        await expect(button("Approve generation cost")).toBeEnabled();
        if (normal)
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBe(390);
        if (normal && process.env.CAPTURE_DIR)
          await page.screenshot({
            animations: "disabled",
            path: process.env.CAPTURE_DIR + "/cost.png",
          });
        if (normal)
          await expect(button("Approve generation cost")).toBeInViewport({
            ratio: 0.98,
          });
        let warning = "";
        page.once("dialog", (d) => {
          warning = d.message();
          return d.dismiss();
        });
        await button("Approve generation cost").click();
        expect(warning).toContain("additional generations");
        expect(writes()).toEqual([...start, "POST responses/run/input"]);
        page.once("dialog", (d) => d.accept());
        await button("Approve generation cost").click();
        await expect(button("Download")).toBeVisible();
        await page.reload();
        await expect(button("Download")).toBeVisible();
        await expect(button("Approve generation cost")).toHaveCount(0);
        await expect(page.getByText("Your image is ready.")).toBeVisible();
        await expect(page.getByText("Waiting for approval")).toHaveCount(0);
        expect(writes()).toEqual([
          ...start,
          "POST responses/run/input",
          "POST agent/runs/op/answer",
        ]);
        const database = new DatabaseSync(join(dir, "studio.sqlite"), {
          readOnly: true,
        });
        expect(
          database.prepare("SELECT revision,stage FROM reviews").all(),
        ).toEqual([{ revision: 2, stage: "approve" }]);
        expect(
          database.prepare("SELECT COUNT(*) AS n FROM cost_answers").get()?.n,
        ).toBe(1);
        database.close();
      } finally {
        child.kill();
      }
    },
  );
