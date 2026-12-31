import { defineConfig } from "@playwright/test";
const baseURL = "http://127.0.0.1:3197";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  timeout: 40000,
  workers: 1,
  use: {
    baseURL,
    channel: process.env.PW_CHANNEL || undefined,
    launchOptions: {
      executablePath: process.env.PW_EXECUTABLE_PATH || undefined,
    },
    viewport: { width: 1440, height: 960 },
    trace: "retain-on-failure",
  },
  globalSetup: "./tests/start-server.ts",
});
