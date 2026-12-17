import { expect, test } from "@playwright/test";
import { login, waitForServiceWorker } from "./helpers";

test("fiado: venda, recebimento em parte, offline e a receber", async ({ page, context }) => {
  await login(page, "fiado");
  await waitForServiceWorker(page);

  await page.getByTestId("manual-open").click();
  await page.getByTestId("manual-amount").pressSequentially("1500");
  await page.getByTestId("manual-fiado").click();
  await page.getByTestId("fiado-name").fill("Maria");
  await page.getByTestId("manual-submit").click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 15,00");
  await expect(page.getByTestId("today-fiado")).toContainText("R$ 15,00 no fiado");
  await expect(page.getByTestId("recent-sales")).toContainText("Fiado · Maria");

  await page.getByRole("link", { name: "Fiado", exact: true }).click();
  const debtor = page.getByTestId("debtor").filter({ hasText: "Maria" });
  await debtor.getByRole("button", { name: "Recebi" }).click();
  const d = page.getByRole("dialog", { name: "Recebi de Maria" });
  await d.getByLabel("Valor recebido").fill("5,00");
  await d.getByRole("button", { name: "Recebi parte" }).click();
  await expect(page.getByTestId("fiado-total")).toHaveText("R$ 10,00");

  // Offline: recebe o resto; fica na fila e envia ao voltar
  await context.setOffline(true);
  await debtor.getByRole("button", { name: "Recebi" }).click();
  await d.getByRole("button", { name: "Recebi tudo" }).click();
  await expect(page.getByTestId("pending-list")).toContainText("Recebido de Maria");
  await context.setOffline(false);
  await expect(page.getByTestId("fiado-total")).toHaveText("R$ 0,00");
  await expect(page.getByTestId("pending-list")).toBeHidden();

  // Receber não soma de novo
  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 15,00");
  await expect(page.getByTestId("report-receivable")).toHaveText("R$ 0,00");
});
