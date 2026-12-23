import { expect, test } from "@playwright/test";
import { login, waitForServiceWorker } from "./helpers";

test("despesas: lançamento, cocos, média, edição, cancelamento e offline", async ({ page, context }) => {
  await login(page, "despesas");
  await waitForServiceWorker(page);

  await page.getByTestId("manual-open").click();
  await page.getByTestId("manual-amount").pressSequentially("150000");
  await page.getByTestId("manual-submit").click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 1.500,00");

  await page.getByRole("link", { name: "Despesas", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nova despesa" });
  await page.getByRole("button", { name: "Lançar despesa" }).click();
  await form.getByRole("button", { name: "Coco", exact: true }).click();
  await form.getByLabel("Valor pago").fill("400,00");
  await expect(form.getByRole("button", { name: "Salvar" })).toBeDisabled(); // coco exige quantidade
  await form.getByLabel("Quantos cocos?").fill("200");
  await form.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 400,00");
  await expect(page.getByTestId("coconut-average")).toHaveText("R$ 7,50");

  await page.getByRole("button", { name: "Cocos que sobraram" }).click();
  const count = page.getByRole("dialog", { name: "Cocos que sobraram" });
  await count.getByLabel("Quantos cocos ainda tem?").fill("50");
  await count.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByTestId("coconut-average")).toHaveText("R$ 10,00");
  await expect(page.getByTestId("last-count")).toContainText("50 cocos");

  // Offline: fica na fila e envia ao voltar
  await context.setOffline(true);
  await page.getByRole("button", { name: "Lançar despesa" }).click();
  await form.getByRole("button", { name: "Cigarro" }).click();
  await form.getByLabel("Valor pago").fill("12,00");
  await form.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByTestId("pending-list")).toContainText("Despesa · Cigarro");
  await context.setOffline(false);
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 412,00");
  await expect(page.getByTestId("pending-list")).toBeHidden();
  await page.screenshot({ path: "e2e/.tmp/despesas.png", fullPage: true });

  await page.getByRole("button", { name: "Editar Cigarro de R$ 12,00" }).click();
  const edit = page.getByRole("dialog", { name: "Editar despesa" });
  await edit.getByLabel("Valor pago").fill("15,00");
  await edit.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 415,00");
  await page.getByRole("button", { name: "Editar Cigarro de R$ 15,00" }).click();
  await edit.getByRole("button", { name: "Cancelar esta despesa" }).click();
  await edit.getByRole("button", { name: "Sim, cancelar despesa" }).click();
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 400,00");

  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-expenses")).toHaveText("Despesas R$ 400,00 · Sobrou R$ 1.100,00");
  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-net")).toHaveText("R$ 1.100,00");
  await page.screenshot({ path: "e2e/.tmp/relatorios.png", fullPage: true });
});
