import { expect, test } from "@playwright/test";
import { login, waitForServiceWorker } from "./helpers";

test("fiado: venda, recebimento em parte, offline e a receber", async ({ page, context }) => {
  await login(page, "fiado");
  await waitForServiceWorker(page);

  await page.getByTestId("manual-open").click();
  await page.getByTestId("manual-amount").pressSequentially("1500");
  await page.getByTestId("manual-fiado").click();
  await page.getByTestId("fiado-name").fill("Maria");
  await page.getByRole("button", { name: /Cadastrar Maria/ }).click();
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

test("fiado: recentes, busca com acento, cliente novo, soma no existente e ver todos", async ({ page }) => {
  await login(page, "fiadobusca");
  const list = page.getByTestId("customer-list").getByRole("button");
  const openPicker = async () => {
    await page.getByTestId("manual-open").click();
    await page.getByTestId("manual-amount").pressSequentially("100");
    await page.getByTestId("manual-fiado").click();
  };
  const save = async () => {
    await page.getByTestId("manual-submit").click();
    await expect(page.getByTestId("manual-entry")).toBeHidden();
    await expect(page.getByTestId("pending-list")).toBeHidden();
  };

  // 5 clientes novos, cadastrados ao salvar a venda
  for (const name of ["Zeca", "Álvaro", "Mariana", "João", "Bia"]) {
    await openPicker();
    await expect(page.getByTestId("manual-submit")).toBeDisabled();
    await page.getByTestId("fiado-name").fill(name);
    await page.getByRole("button", { name: `Cadastrar ${name}` }).click();
    await save();
  }

  await openPicker();
  await expect(list).toHaveText([/Bia/, /João/, /Mariana/]);
  // Ver todos em ordem alfabética
  await page.getByRole("button", { name: "Ver todos os clientes" }).click();
  await expect(list).toHaveText([/Álvaro/, /Bia/, /João/, /Mariana/, /Zeca/]);
  // Escolhido fora dos recentes continua visível ao voltar
  await list.filter({ hasText: "Zeca" }).click();
  await page.getByRole("button", { name: "Ver menos" }).click();
  await expect(list.filter({ hasText: "Zeca" })).toBeInViewport();
  await expect(list.filter({ hasText: "Zeca" })).toHaveAttribute("aria-pressed", "true");
  // Editar o texto desfaz a seleção; Enter não salva
  await page.getByTestId("fiado-name").fill("ana");
  await expect(page.getByTestId("manual-submit")).toBeDisabled();
  await page.getByTestId("fiado-name").press("Enter");
  await expect(page.getByTestId("manual-entry")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cadastrar ana" })).toBeVisible();
  // Busca sem acento acha o existente; a venda soma na dívida dele
  await page.getByTestId("fiado-name").fill("  joao ");
  await list.filter({ hasText: "João" }).click();
  await save();

  await page.getByRole("link", { name: "Fiado", exact: true }).click();
  await expect(page.getByTestId("debtor")).toHaveCount(5);
  await expect(page.getByTestId("debtor").filter({ hasText: "João" })).toContainText("R$ 2,00");
});

test("fiado: cadastrar cliente na página, sem repetir", async ({ page, context }) => {
  await login(page, "fiadocad");
  await page.getByRole("link", { name: "Fiado", exact: true }).click();
  const add = async (name: string) => {
    await page.getByRole("button", { name: "Cadastrar cliente" }).click();
    const d = page.getByRole("dialog", { name: "Cadastrar cliente" });
    await d.getByLabel("Nome").fill(name);
    await d.getByRole("button", { name: "Salvar" }).click();
    await expect(d).toBeHidden();
  };
  await add("Carla");
  await expect(page.getByRole("main")).toContainText("Cadastro de Carla salvo.");
  await add("  carla ");
  await expect(page.getByRole("main")).toContainText("Carla já está no cadastro.");
  await expect(page.getByTestId("debtor")).toHaveCount(0); // saldo zero não entra na lista

  await context.setOffline(true);
  await expect(page.getByRole("button", { name: "Cadastrar cliente" })).toBeDisabled();
  await context.setOffline(false);

  // Aparece na busca do fiado, sem dívida
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await page.getByTestId("manual-open").click();
  await page.getByTestId("manual-amount").pressSequentially("100");
  await page.getByTestId("manual-fiado").click();
  await page.getByTestId("fiado-name").fill("carl");
  await expect(page.getByTestId("customer-list")).toContainText("CarlaNão deve nada");
});
