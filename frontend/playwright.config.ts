import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3917);
const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT ?? 18181);
const BASE = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1, // backend e arquivo de transcrição mock são compartilhados
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: BASE,
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    permissions: ["microphone"],
    trace: "retain-on-failure",
    launchOptions: {
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    },
  },
  projects: [{ name: "chromium-mobile", use: { browserName: "chromium" } }],
  webServer: [
    {
      command: "./e2e/start-backend.sh",
      url: `http://127.0.0.1:${BACKEND_PORT}/healthz`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: { E2E_BACKEND_PORT: String(BACKEND_PORT), E2E_ORIGIN: BASE },
    },
    {
      command: "./e2e/start-frontend.sh",
      url: `${BASE}/login`,
      timeout: 300_000,
      reuseExistingServer: false,
      env: { E2E_BACKEND_PORT: String(BACKEND_PORT), E2E_PORT: String(PORT) },
    },
  ],
});
