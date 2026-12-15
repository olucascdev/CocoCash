// TASK-048: rede pendurada no celular (troca 4G↔Wi-Fi, PWA congelado). O motor usa
// prazos curtos injetados (mesma lógica dos 120 s/15 s de produção).
import { expect, test, type Page } from "@playwright/test";
import { login, recordOnce, setTranscript } from "./helpers";

const SHORT = { uploadMs: 3_000, requestMs: 2_000, runStallMs: 8_000, lockMs: 1_000, staleOnResumeMs: 1_000, staleOnRetryMs: 500 };

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => {
    (window as unknown as { __COCOCASH_TEST_TIMEOUTS__: unknown }).__COCOCASH_TEST_TIMEOUTS__ = t;
  }, SHORT);
  setTranscript("quinze reais");
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

function outboxStates(page: Page) {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const req = indexedDB.open("cococash");
        req.onsuccess = () => {
          const all = req.result.transaction("outbox", "readonly").objectStore("outbox").getAll();
          all.onsuccess = () => resolve((all.result as { state: string }[]).map((i) => i.state));
          all.onerror = () => reject(all.error);
        };
        req.onerror = () => reject(req.error);
      }),
  );
}

test("1º POST /voice nunca responde: sai de 'Enviando…' no prazo e o 2º item é enviado", async ({ page }) => {
  await login(page, "pendurada");
  let posts = 0;
  await page.route("**/api/v1/voice", async (route) => {
    if (route.request().method() === "POST" && ++posts === 1) return; // pendura para sempre
    await route.continue();
  });

  await recordOnce(page);
  await expect.poll(() => outboxStates(page)).toEqual(["uploading"]);
  await recordOnce(page);
  await expect(page.getByTestId("pending-count")).toHaveText(/2 envios pendentes/);

  // o 2º é enviado sem esperar o 1º (que estourou o prazo e foi para retry_wait)
  await expect(page.getByTestId("today-total")).toHaveText("R$ 15,00", { timeout: 15_000 });
  // depois do backoff o 1º é reenviado com o MESMO UUID
  await expect(page.getByTestId("pending-count")).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId("today-total")).toHaveText("R$ 30,00");
  expect(posts).toBeGreaterThanOrEqual(3);

  // Ajustes → Diagnóstico registra o timeout
  await page.getByRole("button", { name: "Ajustes" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes" });
  await settings.getByRole("button", { name: "Diagnóstico" }).click();
  await expect(settings.getByTestId("diagnostics")).toContainText("sem resposta no prazo");
  await expect(settings.getByTestId("diagnostics")).toContainText("resposta");
  await expect(settings.getByTestId("diagnostics")).not.toContainText("quinze");
});

test("descarte com servidor inacessível termina com confirmação explícita", async ({ page }) => {
  await login(page, "descarte");
  await page.route("**/api/v1/voice", (route) => route.abort("connectionrefused"));
  await page.route("**/api/v1/voice/*", () => undefined); // consulta nunca responde
  await recordOnce(page);
  await expect(page.getByTestId("pending-count")).toHaveText(/1 envio pendente/);
  await expect.poll(() => outboxStates(page)).toEqual(["retry_wait"]);

  await page.getByRole("link", { name: "Histórico", exact: true }).click();
  const list = page.getByTestId("pending-list");
  await list.getByRole("button", { name: "Descartar" }).click();
  await list.getByRole("button", { name: "Sim, descartar áudio" }).click();
  await expect(list).toContainText("Não foi possível confirmar se esta gravação já virou venda", { timeout: 10_000 });
  await list.getByRole("button", { name: "Descartar mesmo assim" }).click();
  await expect(page.getByTestId("pending-list")).toBeHidden();
  expect(await outboxStates(page)).toEqual([]);
});

test("reload com item em 'uploading' recupera e envia o mesmo UUID", async ({ page }) => {
  await login(page, "orfao");
  await page.route("**/api/v1/voice", () => undefined); // pendura
  await recordOnce(page);
  await expect.poll(() => outboxStates(page)).toEqual(["uploading"]);
  const id = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const req = indexedDB.open("cococash");
        req.onsuccess = () => {
          const all = req.result.transaction("outbox", "readonly").objectStore("outbox").getAllKeys();
          all.onsuccess = () => resolve(String(all.result[0]));
        };
      }),
  );
  await page.unrouteAll({ behavior: "ignoreErrors" });

  await page.reload();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 15,00", { timeout: 15_000 });
  await expect(page.getByTestId("pending-count")).toBeHidden();
  // o servidor tem exatamente a operação com o UUID original
  const op = await page.evaluate(async (opId) => (await fetch(`/api/v1/voice/${opId}`)).json(), id);
  expect(op.operation_id).toBe(id);
  expect(op.status).toBe("accepted");
});
