// Canceladas fora das listas por padrão: Início mostra as 3 últimas CONCLUÍDAS,
// Histórico abre em "Concluídas" e o botão "Ver histórico" leva até lá.
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

async function registrar(page: Page, digits: string, shown: string) {
  await page.getByTestId("manual-open").click();
  await page.getByTestId("manual-amount").pressSequentially(digits);
  await page.getByTestId("manual-submit").click();
  await expect(page.getByTestId("receipt")).toContainText(shown);
}

test("4 vendas, 1 cancelada: Início mostra 3 concluídas; Histórico esconde a cancelada; Ver histórico navega", async ({ page }) => {
  await login(page, "ultimas");
  await expect(page.getByTestId("recent-empty")).toBeVisible();

  await registrar(page, "100", "R$ 1,00");
  await registrar(page, "200", "R$ 2,00");
  await registrar(page, "300", "R$ 3,00");
  await registrar(page, "400", "R$ 4,00");
  // Cancela a mais recente pelo recibo
  const receipt = page.getByTestId("receipt");
  await receipt.getByRole("button", { name: "Desfazer" }).click();
  await page.getByRole("dialog", { name: "Desfazer venda" }).getByRole("button", { name: "Sim, cancelar venda" }).click();
  await expect(receipt).toContainText("Venda desfeita");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 6,00");

  const recent = page.getByTestId("recent-sales");
  await expect(recent.locator("li")).toHaveCount(3);
  await expect(recent.locator("li").nth(0)).toContainText("R$ 3,00");
  await expect(recent.locator("li").nth(1)).toContainText("R$ 2,00");
  await expect(recent.locator("li").nth(2)).toContainText("R$ 1,00");
  await expect(recent).not.toContainText("R$ 4,00");

  // Botão Ver histórico (>= 44px) navega
  const see = page.getByRole("link", { name: "Ver histórico" });
  expect((await see.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await see.click();
  await expect(page).toHaveURL(/\/historico$/);
  await expect(page.getByRole("heading", { name: "Histórico" })).toBeVisible();

  const history = page.getByTestId("sales-history");
  await expect(page.getByLabel("Situação")).toHaveValue("completed");
  await expect(history).toContainText("R$ 1,00");
  await expect(history).toContainText("R$ 3,00");
  await expect(history).not.toContainText("R$ 4,00");
  await expect(history).not.toContainText("Cancelada");
  // Só no filtro explícito
  await page.getByLabel("Situação").selectOption("canceled");
  await expect(history).toContainText("R$ 4,00");
  await expect(history).not.toContainText("R$ 1,00");
});
