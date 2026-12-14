import { expect, test } from "@playwright/test";
import { login, recordOnce, setTranscript } from "./helpers";

test("olho oculta só os cartões de resumo e a preferência persiste no aparelho", async ({ page }) => {
  await login(page, "olho");
  setTranscript("quinze reais");
  await recordOnce(page);
  const today = page.getByTestId("today-total");
  const week = page.getByTestId("week-total");
  const month = page.getByTestId("month-total");
  await expect(today).toHaveText("R$ 15,00");

  const toggle = page.getByRole("button", { name: "Ocultar valores" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();

  const showBtn = page.getByRole("button", { name: "Mostrar valores" });
  await expect(showBtn).toHaveAttribute("aria-pressed", "true");
  for (const card of [today, week, month]) {
    await expect(card).toContainText("R$ ••••");
    await expect(card).not.toContainText("15,00");
  }
  // leitor de tela ouve "valor oculto", não os pontos
  await expect(today.getByText("valor oculto")).toHaveClass(/sr-only/);
  await expect(today.locator('[aria-hidden="true"]')).toHaveText("R$ ••••");
  // contagem, recibo e Últimas vendas continuam com valores
  await expect(page.getByTestId("today-count")).toHaveText("1 venda realizada");
  await expect(page.getByTestId("receipt")).toContainText("R$ 15,00");
  await expect(page.getByTestId("recent-sales")).toContainText("R$ 15,00");

  // Recarregar: continua oculto (e o valor real não aparece)
  await page.reload();
  await expect(page.getByTestId("today-count")).toHaveText("1 venda realizada");
  await expect(page.getByRole("button", { name: "Mostrar valores" })).toHaveAttribute("aria-pressed", "true");
  await expect(today).toContainText("R$ ••••");
  await expect(today).not.toContainText("15,00");
  await expect(page.getByTestId("recent-sales")).toContainText("R$ 15,00");
  expect(await page.evaluate(() => localStorage.getItem("cococash:hide-values"))).toBe("1");

  // Histórico e Relatórios não são afetados
  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 15,00");
  await page.getByRole("link", { name: "Início", exact: true }).click();

  // Mostrar de novo
  await page.getByRole("button", { name: "Mostrar valores" }).click();
  await expect(today).toHaveText("R$ 15,00");
  await expect(week).toHaveText("R$ 15,00");
  await expect(month).toHaveText("R$ 15,00");
  expect(await page.evaluate(() => localStorage.getItem("cococash:hide-values"))).toBeNull();
});
