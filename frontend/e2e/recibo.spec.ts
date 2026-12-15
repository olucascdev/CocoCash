import { expect, test } from "@playwright/test";
import { login, recordOnce, setTranscript } from "./helpers";

// Bug: o recibo reaparecia ao voltar para o Início (resultado reaplicado ao remontar).
test("recibo fechado não reaparece ao trocar de aba", async ({ page }) => {
  await login(page, "recibo");
  setTranscript("vendi 35 reais");
  await recordOnce(page);
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toContainText("R$ 35,00");
  await receipt.getByRole("button", { name: "Fechar recibo" }).click();
  await expect(receipt).toBeHidden();

  await page.getByRole("link", { name: "Histórico", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Histórico" })).toBeVisible();
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 35,00");
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("receipt")).toHaveCount(0);
  await expect(page.getByTestId("voice-feedback")).toHaveCount(0);
  await expect(page.getByTestId("today-count")).toHaveText("1 venda realizada");
});

test("recibo não fechado não volta como novo pedido; revisão também não", async ({ page }) => {
  await login(page, "recibo");
  setTranscript("dez reais");
  await recordOnce(page);
  await expect(page.getByTestId("receipt")).toContainText("R$ 10,00");

  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-total")).toBeVisible();
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 45,00");
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("voice-feedback")).toHaveCount(0);

  // aviso de revisão: some ao sair e voltar; continua acessível no Histórico
  setTranscript("vendi um litro");
  await recordOnce(page);
  await expect(page.getByTestId("voice-feedback")).toContainText("Precisa revisar");
  await page.getByRole("link", { name: "Histórico", exact: true }).click();
  await expect(page.getByTestId("reviews-list")).toContainText("vendi um litro");
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 45,00");
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("voice-feedback")).toHaveCount(0);
  await expect(page.getByText("1 gravação precisa de revisão")).toBeVisible();
});

test("venda sincronizada enquanto o usuário está em outra aba não vira recibo depois", async ({ page, context }) => {
  await login(page, "recibo");
  const before = await page.getByTestId("today-total").textContent();
  await context.setOffline(true);
  setTranscript("cinco reais");
  await recordOnce(page);
  await expect(page.getByTestId("pending-count")).toBeVisible();
  await page.getByRole("link", { name: "Histórico", exact: true }).click();
  await expect(page.getByTestId("pending-list")).toContainText("Envios pendentes (1)");
  await context.setOffline(false);
  await expect(page.getByTestId("pending-list")).toBeHidden({ timeout: 30_000 });
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-total")).not.toHaveText(before ?? "");
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("receipt")).toHaveCount(0);
});
