import { expect, test } from "@playwright/test";
import { login, recordOnce, setTranscript, waitForServiceWorker } from "./helpers";

test("offline → gravar → reload (app shell do SW) → reconectar → envio", async ({ page, context }) => {
  setTranscript("quinze reais");
  await login(page, "offline");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");
  await waitForServiceWorker(page);
  // visita as outras telas online para guardar snapshots locais
  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 0,00");
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");

  const voicePosts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/v1/voice")) voicePosts.push(r.url());
  });

  await context.setOffline(true);
  await recordOnce(page);
  await expect(page.getByTestId("voice-feedback")).toContainText("Áudio salvo. Aguardando conexão.");
  await expect(page.getByTestId("pending-count")).toHaveText(/1 gravação pendente/);

  // Reload offline: app shell servido pelo Service Worker; pendência continua local
  await page.reload();
  await expect(page.getByRole("heading", { name: "Vendas de hoje" })).toBeVisible();
  await expect(page.getByText("Sem conexão. Você pode gravar")).toBeVisible();
  await expect(page.getByTestId("pending-count")).toHaveText(/1 gravação pendente/);
  await expect(page.getByTestId("stale-notice")).toContainText("Atualizado às");

  // Navegação offline para outra rota precacheada
  await page.goto("/historico");
  await expect(page.getByRole("heading", { name: "Histórico" })).toBeVisible();
  await expect(page.getByTestId("pending-list")).toContainText("Gravações pendentes (1)");
  await page.goto("/relatorios");
  await expect(page.getByTestId("stale-notice")).toBeVisible();
  await expect(page.getByText("1 gravação pendente não está incluída")).toBeVisible();
  await page.goto("/");
  await expect(page.getByTestId("pending-count")).toBeVisible();

  // Gravação offline adicional após reload
  setTranscript("vinte reais");
  await recordOnce(page);
  await expect(page.getByTestId("pending-count")).toHaveText(/2 gravações pendentes/);

  // Reconectar com o app aberto → envio automático, outbox esvazia
  await context.setOffline(false);
  await expect(page.getByTestId("pending-count")).toBeHidden({ timeout: 30_000 });
  await expect(page.getByTestId("today-total")).toHaveText("R$ 40,00");
  expect(voicePosts.length).toBeGreaterThanOrEqual(2);
  const outboxLeft = await page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open("cococash");
        req.onsuccess = () => {
          const tx = req.result.transaction("outbox", "readonly");
          const c = tx.objectStore("outbox").count();
          c.onsuccess = () => resolve(c.result);
          c.onerror = () => reject(c.error);
        };
        req.onerror = () => reject(req.error);
      }),
  );
  expect(outboxLeft).toBe(0);

  // Nenhum token no armazenamento local
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toMatch(/eyJ|cc_access|cc_refresh/);
});
