import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5199",
    // Uses the Chrome that is already installed. In CI, `npx playwright install chromium` and drop this line.
    channel: process.env.CI ? undefined : "chrome",
    launchOptions: {
      // Lets two tabs on one machine connect with plain host candidates instead of mDNS names.
      args: ["--disable-features=WebRtcHideLocalIpsWithMdns"],
    },
  },
  webServer: {
    command: "npm run dev -- --port 5199 --host 127.0.0.1",
    url: "http://127.0.0.1:5199/e2e/harness.html",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
