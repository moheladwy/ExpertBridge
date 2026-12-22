import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/browser",
  workers: 1,
  timeout: 120_000,
  use: {
    baseURL: "http://127.0.0.1:3413",
    browserName: "chromium",
    reducedMotion: "reduce",
  },
  webServer: {
    command: "npm run gallery:start",
    url: "http://127.0.0.1:3413",
    reuseExistingServer: !process.env.CI,
  },
});
