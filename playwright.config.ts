import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  timeout: 60000,
  expect: { timeout: 12000 },
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5173",
    headless: true,
    actionTimeout: 10000,
    trace: "retain-on-failure",
    launchOptions: {
      args: (process.env.CHROMIUM_FLAGS || "").split(" ").filter(Boolean),
      executablePath:
        process.env.CHROMIUM_PATH || process.env.CHROMIUM_EXECUTABLE_PATH,
    },
  },
  webServer: [
    {
      command: "npm run dev -- --host 127.0.0.1 --strictPort",
      port: 5173,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "npm run relay",
      url: "http://127.0.0.1:8787/healthz",
      reuseExistingServer: !process.env.CI,
    },
  ],
});
