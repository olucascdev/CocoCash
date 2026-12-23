import { expect, test } from "@playwright/test";
import { login, waitForServiceWorker } from "./helpers";

test("despesas: lançamento, edição, cancelamento e offline", async ({ page, context }) => {
  await login(page, "despesas");
  await waitForServiceWorker(page);

  await page.getByTestId("manual-open").click();
  await page.getByTestId("manual-amount").pressSequentially("150000");
  await page.getByTestId("manual-submit").click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 1.500,00");

  await page.getByRole("link", { name: "Despesas", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nova despesa" });
  await page.getByRole("button", { name: "Lançar despesa" }).click();
  await form.getByLabel("Categoria").selectOption("coco");
  await form.getByLabel("Preço de cada coco").fill("2,00");
  await expect(form.getByRole("button", { name: "Salvar" })).toBeDisabled(); // coco exige quantidade
  await form.getByLabel("Quantos cocos?").fill("200");
  await expect(form.getByTestId("expense-total")).toHaveText("Total: R$ 400,00"); // preço × quantidade
  await form.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 400,00");
  // Offline: fica na fila e envia ao voltar
  await context.setOffline(true);
  await page.getByRole("button", { name: "Lançar despesa" }).click();
  await form.getByLabel("Categoria").selectOption("cigarro");
  await form.getByLabel("Preço de cada um").fill("12,00");
  await form.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByTestId("pending-list")).toContainText("Despesa · Cigarro");
  await context.setOffline(false);
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 412,00");
  await expect(page.getByTestId("pending-list")).toBeHidden();
  await page.screenshot({ path: "e2e/.tmp/despesas.png", fullPage: true });

  await page.getByRole("button", { name: "Editar Cigarro de R$ 12,00" }).click();
  const edit = page.getByRole("dialog", { name: "Editar despesa" });
  await edit.getByLabel("Preço de cada um").fill("15,00");
  await edit.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 415,00");
  await page.getByRole("button", { name: "Editar Cigarro de R$ 15,00" }).click();
  await edit.getByRole("button", { name: "Cancelar esta despesa" }).click();
  await edit.getByRole("button", { name: "Sim, cancelar despesa" }).click();
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 400,00");
  await expect(page.getByTestId("expenses")).not.toContainText("Cigarro"); // cancelada some da tela

  // Nome digitado, sem cadastro
  await page.getByRole("button", { name: "Lançar despesa" }).click();
  await form.getByLabel("Categoria").selectOption("outros");
  await form.getByLabel("Qual despesa?").fill("Gelo");
  await form.getByLabel("Preço de cada um").fill("7,00");
  await form.getByRole("button", { name: "Salvar" }).click();
  await page.getByRole("button", { name: "Editar Gelo de R$ 7,00" }).click();
  await expect(edit.getByLabel("Qual despesa?")).toHaveValue("Gelo");
  await edit.getByRole("button", { name: "Cancelar esta despesa" }).click();
  await edit.getByRole("button", { name: "Sim, cancelar despesa" }).click();
  await expect(page.getByTestId("expenses-total")).toHaveText("R$ 400,00");

  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-net")).toHaveText("R$ 1.100,00");
  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-net")).toHaveText("R$ 1.100,00");
  await page.screenshot({ path: "e2e/.tmp/relatorios.png", fullPage: true });
});
