import { expect, test } from "@playwright/test";
import { login, recordOnce, setTranscript } from "./helpers";

test("login → gravar → venda → editar → cancelar → relatório", async ({ page }) => {
  // Rotas protegidas redirecionam ao login sem sessão
  await page.goto("/historico");
  await expect(page).toHaveURL(/\/login$/);

  // Login inválido
  await page.getByLabel("E-mail").fill("fluxo@e2e.test");
  await page.getByLabel("Senha").fill("senha-errada-000");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("E-mail, telefone ou senha incorretos.")).toBeVisible();

  await login(page, "fluxo");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");
  await expect(page.getByTestId("today-count")).toHaveText("0 vendas realizadas");

  // Gravar "quinze reais" → venda sem confirmação obrigatória
  setTranscript("quinze reais");
  await recordOnce(page);
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toContainText("Venda registrada ✓");
  await expect(receipt).toContainText("Já somada ao total de hoje");
  await expect(receipt).toContainText("R$ 15,00");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 15,00");
  await expect(page.getByTestId("today-count")).toHaveText("1 venda realizada");

  // Editar pelo recibo: 15 → 10 (transcrição preservada e exibida)
  await receipt.getByRole("button", { name: "Editar" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar venda" });
  await expect(dialog.getByTestId("transcription")).toContainText("quinze reais");
  await dialog.getByLabel("Valor correto").fill("10,00");
  await dialog.getByRole("button", { name: "Salvar valor" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 10,00");
  await expect(receipt).toContainText("R$ 10,00");

  // Segunda venda (variante por extenso)
  setTranscript("vendi vinte e cinco reais");
  await recordOnce(page);
  await expect(receipt).toContainText("R$ 25,00");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 35,00");
  await expect(page.getByTestId("week-total")).toHaveText("R$ 35,00");
  await expect(page.getByTestId("month-total")).toHaveText("R$ 35,00");

  // Cancelar a de R$ 25,00 no histórico, com confirmação
  await page.getByRole("link", { name: "Histórico", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Histórico" })).toBeVisible();
  const history = page.getByTestId("sales-history");
  await expect(history).toContainText("R$ 25,00");
  await history.getByRole("button", { name: /Editar venda de R\$ 25,00/ }).click();
  const edit = page.getByRole("dialog", { name: "Editar venda" });
  await edit.getByRole("button", { name: "Cancelar esta venda" }).click();
  await edit.getByRole("button", { name: "Sim, cancelar venda" }).click();
  await expect(edit).toBeHidden();
  // Padrão = Concluídas: a cancelada some da lista; aparece só no filtro explícito.
  await expect(history).not.toContainText("R$ 25,00");
  await page.getByLabel("Situação").selectOption("canceled");
  await expect(history.getByText("Cancelada")).toBeVisible();
  await expect(history.getByRole("button", { name: /Editar venda de R\$ 25,00/ })).toHaveCount(0);
  await history.getByRole("button", { name: /Ver venda de R\$ 25,00/ }).click();
  const view = page.getByRole("dialog", { name: "Editar venda" });
  await expect(view).toContainText("Esta venda está cancelada");
  await expect(view.getByRole("button", { name: "Salvar valor" })).toHaveCount(0);
  await view.getByRole("button", { name: "Fechar" }).click();

  // Volta ao padrão (Concluídas)
  await page.getByLabel("Situação").selectOption("completed");
  await expect(history).not.toContainText("R$ 25,00");
  await expect(history).toContainText("R$ 10,00");

  // Relatório do dia: só a venda confirmada (editada)
  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 10,00");
  await expect(page.getByTestId("report-count")).toHaveText("1");
  await expect(page.getByTestId("report-average")).toHaveText("R$ 10,00");
  await expect(page.getByTestId("report-chart")).toBeVisible();

  // Semana e mês
  await page.getByRole("tab", { name: "Semana" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 10,00");
  await page.getByRole("tab", { name: "Mês" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 10,00");

  // Período anterior vazio: R$ 0,00 sem erro; voltar ao atual
  await page.getByRole("button", { name: "Período anterior" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 0,00");
  await expect(page.getByTestId("report-average")).toHaveText("R$ 0,00");
  await expect(page.getByText("Nenhuma venda neste período.")).toBeVisible();
  await page.getByRole("button", { name: "Voltar para o atual" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 10,00");

  // Início reflete edição + cancelamento
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 10,00");
  // Canceladas não aparecem (nem com Editar) nas últimas vendas; ficam no Histórico.
  const recent = page.getByTestId("recent-sales");
  await expect(recent).toContainText("R$ 10,00");
  await expect(recent).not.toContainText("R$ 25,00");
  await expect(recent.getByRole("button", { name: /R\$ 25,00/ })).toHaveCount(0);

  // Sair (sem pendências) bloqueia acesso
  await page.getByRole("button", { name: "Ajustes" }).click();
  await page.getByRole("dialog", { name: "Ajustes" }).getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("Desfazer pelo recibo cancela a venda", async ({ page }) => {
  await login(page, "fluxo");
  await expect(page.getByTestId("today-total")).toHaveText(/^R\$ \d/);
  const before = await page.getByTestId("today-total").textContent();
  setTranscript("cinco reais");
  await recordOnce(page);
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toContainText("R$ 5,00");
  await receipt.getByRole("button", { name: "Desfazer" }).click();
  const d = page.getByRole("dialog", { name: "Desfazer venda" });
  await d.getByRole("button", { name: "Sim, cancelar venda" }).click();
  await expect(receipt).toContainText("Venda desfeita");
  await expect(page.getByTestId("today-total")).toHaveText(before ?? "");
});
