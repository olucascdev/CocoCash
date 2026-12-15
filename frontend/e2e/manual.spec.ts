// TASK-050 (D-18) + roteiro E2E deixado pelo front na TASK-051: lançamento manual
// pela mesma fila da voz (online, offline, resposta perdida/reenvio sem duplicar).
import { expect, test, type Page } from "@playwright/test";
import { login, recordOnce, setTranscript } from "./helpers";

const SHORT = { uploadMs: 3_000, requestMs: 2_000, runStallMs: 8_000, lockMs: 1_000, staleOnResumeMs: 1_000, staleOnRetryMs: 500 };

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => {
    (window as unknown as { __COCOCASH_TEST_TIMEOUTS__: unknown }).__COCOCASH_TEST_TIMEOUTS__ = t;
  }, SHORT);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

function sheet(page: Page) {
  return page.getByRole("dialog", { name: "Digitar valor da venda" });
}

async function typeAmount(page: Page, digits: string) {
  await page.getByTestId("manual-open").click();
  await expect(sheet(page)).toBeVisible();
  await page.getByTestId("manual-amount").pressSequentially(digits);
}

test("recibo da voz: Fechar é o botão principal; folha de digitar valor (abrir, digitar, limites, fechar)", async ({ page }) => {
  await login(page, "manual");
  // 1. Recibo
  setTranscript("quinze reais");
  await recordOnce(page);
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toContainText("R$ 15,00");
  await expect(receipt).toContainText("Venda registrada ✓");
  await expect(receipt).toContainText("Já somada ao total de hoje");
  const ok = receipt.getByRole("button", { name: "Fechar recibo", exact: true });
  await expect(ok).toBeVisible();
  await expect(receipt.getByRole("button").first()).toHaveText("Fechar");
  expect((await ok.boundingBox())!.height).toBeGreaterThanOrEqual(52);
  const edit = await receipt.getByRole("button", { name: "Editar" }).boundingBox();
  const undo = await receipt.getByRole("button", { name: "Desfazer" }).boundingBox();
  expect(Math.abs(edit!.y - undo!.y)).toBeLessThan(2); // mesma linha
  expect(edit!.y).toBeGreaterThan((await ok.boundingBox())!.y); // abaixo do Fechar
  await ok.click();
  await expect(receipt).toBeHidden();

  // 2. Abrir
  await page.getByTestId("manual-open").click();
  await expect(sheet(page)).toBeVisible();
  const amount = page.getByTestId("manual-amount");
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue("R$ 0,00");
  await expect(amount).toHaveAttribute("inputmode", "numeric");
  const submit = page.getByTestId("manual-submit");
  await expect(submit).toBeDisabled();

  // 3. Digitação em centavos
  await amount.pressSequentially("1");
  await expect(amount).toHaveValue("R$ 0,01");
  await amount.pressSequentially("5");
  await expect(amount).toHaveValue("R$ 0,15");
  await amount.pressSequentially("00");
  await expect(amount).toHaveValue("R$ 15,00");
  await expect(submit).toHaveText("Registrar R$ 15,00");
  await expect(submit).toBeEnabled();
  await amount.press("Backspace");
  await expect(amount).toHaveValue("R$ 1,50");

  // 4. Limites
  await amount.fill("");
  await amount.pressSequentially("1000001");
  await expect(sheet(page)).toContainText("O valor máximo de uma venda é R$ 10.000,00.");
  await expect(submit).toBeDisabled();
  for (let i = 0; i < 7; i++) await amount.press("Backspace");
  await expect(amount).toHaveValue("R$ 0,00");
  await expect(submit).toBeDisabled();

  // 5. Fechar: Esc, fundo, Cancelar; reabrir volta a R$ 0,00
  await amount.pressSequentially("99");
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await page.getByTestId("manual-open").click();
  await expect(page.getByTestId("manual-amount")).toHaveValue("R$ 0,00");
  await page.mouse.click(195, 30); // fundo, acima da folha
  await expect(sheet(page)).toBeHidden();
  await page.getByTestId("manual-open").click();
  await sheet(page).getByRole("button", { name: "Cancelar" }).click();
  await expect(sheet(page)).toBeHidden();

  // 7. Mobile: folha encostada no rodapé, botões ≥ 44px
  await page.getByTestId("manual-open").click();
  const box = (await page.getByTestId("manual-entry").boundingBox())!;
  const vp = page.viewportSize()!;
  expect(Math.abs(box.y + box.height - vp.height)).toBeLessThan(2);
  for (const b of await sheet(page).getByRole("button").all()) {
    if (await b.isVisible()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press("Escape");
});

test("registrar R$ 15,00 online: recibo, total do dia e rótulo Manual no histórico", async ({ page }) => {
  await login(page, "manual");
  // espera o resumo carregar ("…" viraria 0 centavos)
  await expect(page.getByTestId("today-total")).toHaveText(/^R\$ \d/);
  const before = (await page.getByTestId("today-total").textContent()) ?? "";
  const cents = Number(before.replace(/\D/g, ""));
  await typeAmount(page, "1500");
  await page.getByTestId("manual-submit").click();
  await expect(sheet(page)).toBeHidden();
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toContainText("R$ 15,00");
  await expect(receipt).toContainText("Já somada ao total de hoje");
  const expected = `R$ ${((cents + 1500) / 100).toFixed(2).replace(".", ",")}`;
  await expect(page.getByTestId("today-total")).toHaveText(expected);
  await expect(page.getByTestId("pending-count")).toBeHidden();

  // Desfazer pelo recibo também funciona na venda manual
  await receipt.getByRole("button", { name: "Desfazer" }).click();
  await page.getByRole("dialog", { name: "Desfazer venda" }).getByRole("button", { name: "Sim, cancelar venda" }).click();
  await expect(receipt).toContainText("Venda desfeita");
  await expect(page.getByTestId("today-total")).toHaveText(before);

  await page.getByRole("link", { name: "Histórico", exact: true }).click();
  await page.getByLabel("Situação").selectOption("canceled"); // a desfeita só aparece no filtro explícito
  await expect(page.getByTestId("sale-manual").first()).toHaveText("Manual");
});

test("offline: fica na fila e envia ao reconectar, sem duplicar", async ({ page, context }) => {
  await login(page, "manualoff");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/v1/sales")) posts.push(String(JSON.parse(r.postData() ?? "{}").operation_id));
  });
  await context.setOffline(true);
  await typeAmount(page, "1500");
  await page.getByTestId("manual-submit").click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByTestId("voice-feedback")).toContainText("Valor salvo. Aguardando conexão.");
  await expect(page.getByTestId("pending-count")).toHaveText(/1 envio pendente/);
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");

  await context.setOffline(false);
  await expect(page.getByTestId("pending-count")).toBeHidden({ timeout: 30_000 });
  await expect(page.getByTestId("today-total")).toHaveText("R$ 15,00");
  expect(new Set(posts).size).toBe(1); // mesmo operation_id em todas as tentativas
});

test("resposta perdida: reenvio do mesmo operation_id não duplica (API e fila)", async ({ page }) => {
  await login(page, "manualrede");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");

  // API: 201 e depois 200 com a mesma venda
  const api = await page.evaluate(async () => {
    const csrf = document.cookie.match(/cc_csrf=([^;]+)/)?.[1] ?? "";
    const body = JSON.stringify({ operation_id: crypto.randomUUID(), sold_at: new Date().toISOString(), amount_cents: 500 });
    const send = () =>
      fetch("/api/v1/sales", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": decodeURIComponent(csrf) }, body });
    const a = await send();
    const b = await send();
    return { a: a.status, b: b.status, ida: (await a.json()).sale.id, idb: (await b.json()).sale.id };
  });
  expect(api.a).toBe(201);
  expect(api.b).toBe(200);
  expect(api.ida).toBe(api.idb);

  // Fila: o 1º POST chega ao servidor, mas a resposta nunca volta (prazo estoura)
  let first = true;
  await page.route("**/api/v1/sales", async (route) => {
    if (route.request().method() === "POST" && first) {
      first = false;
      await route.fetch(); // servidor grava
      return; // resposta perdida
    }
    await route.continue();
  });
  await page.reload();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 5,00");
  await typeAmount(page, "1500");
  await page.getByTestId("manual-submit").click();
  // depois do prazo (2 s) + backoff (5 s), reenvia o MESMO UUID: 200, sem duplicar
  await expect(page.getByTestId("pending-count")).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId("today-total")).toHaveText("R$ 20,00");
  await page.waitForTimeout(1_000);
  await expect(page.getByTestId("today-total")).toHaveText("R$ 20,00");
});
