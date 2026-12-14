import { expect, test } from "@playwright/test";
import { login, recordOnce, setTranscript } from "./helpers";

test("Whisper indisponível: sem venda fictícia, áudio preservado, retry manual", async ({ page }) => {
  await login(page, "whisper");
  setTranscript("__FAIL__");
  await recordOnce(page);
  await expect(page.getByTestId("voice-feedback")).toContainText("Não foi possível processar o áudio agora");
  await expect(page.getByTestId("pending-count")).toHaveText(/1 gravação pendente/);
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");

  setTranscript("quinze reais");
  await page.getByTestId("voice-feedback").getByRole("button", { name: "Tentar novamente" }).click();
  await expect(page.getByTestId("receipt")).toContainText("R$ 15,00");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 15,00");
  await expect(page.getByTestId("pending-count")).toBeHidden();
});

test("revisão: confirmar valor e descartar outra gravação", async ({ page }) => {
  await login(page, "revisao");
  setTranscript("vendi um litro");
  await recordOnce(page);
  const fb = page.getByTestId("voice-feedback");
  await expect(fb).toContainText("Precisa revisar: Valor não informado");
  await expect(fb).toContainText("vendi um litro");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");

  await fb.getByRole("button", { name: "Revisar agora" }).click();
  const d = page.getByRole("dialog", { name: "Revisar gravação" });
  await expect(d.getByTestId("review-transcription")).toContainText("vendi um litro");
  await d.getByLabel("Qual foi o valor da venda?").fill("12,50");
  await d.getByRole("button", { name: "Registrar venda" }).click();
  await expect(d).toBeHidden();
  await expect(page.getByTestId("receipt")).toContainText("R$ 12,50");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 12,50");

  // Segunda gravação ambígua: descartar pelo Histórico
  setTranscript("dez ou quinze reais");
  await recordOnce(page);
  await expect(fb).toContainText("Precisa revisar");
  await page.getByRole("link", { name: "Histórico" }).click();
  const reviews = page.getByTestId("reviews-list");
  await expect(reviews).toContainText("dez ou quinze reais");
  await reviews.getByRole("button", { name: "Revisar" }).click();
  const d2 = page.getByRole("dialog", { name: "Revisar gravação" });
  await d2.getByRole("button", { name: "Não foi venda — descartar" }).click();
  await d2.getByRole("button", { name: "Sim, descartar" }).click();
  await expect(d2).toBeHidden();
  await expect(page.getByText("Nenhuma gravação para revisar.")).toBeVisible();
  await page.getByRole("link", { name: "Início", exact: true }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 12,50");
});

test("logout com pendência alerta; outra conta não envia pendências alheias", async ({ page }) => {
  await login(page, "sessao");
  setTranscript("quinze reais");
  // Servidor inalcançável só para o envio de voz: a gravação fica pendente online.
  await page.route("**/api/v1/voice", (route) => route.abort("connectionrefused"));
  await recordOnce(page);
  await expect(page.getByTestId("pending-count")).toHaveText(/1 gravação pendente/);

  await page.getByRole("button", { name: "Ajustes" }).click();
  const settings = page.getByRole("dialog", { name: "Ajustes" });
  await settings.getByRole("button", { name: "Sair" }).click();
  await expect(settings).toContainText("1 gravação que ainda não foi enviada");
  await settings.getByRole("button", { name: "Sair mesmo assim" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.unroute("**/api/v1/voice");
  const voicePosts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/v1/voice")) voicePosts.push(r.url());
  });
  await page.getByLabel("E-mail").fill("outro@e2e.test");
  await page.getByLabel("Senha").fill("senha-e2e-12345");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("de outra conta")).toBeVisible();
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 0,00");
  await expect(page.getByTestId("pending-count")).toBeHidden();
  await page.waitForTimeout(1500);
  expect(voicePosts).toEqual([]);

  // A dona original entra de novo: a pendência é enviada para a conta certa
  await page.getByRole("button", { name: "Ajustes" }).click();
  await page.getByRole("dialog", { name: "Ajustes" }).getByRole("button", { name: "Sair" }).click();
  await login(page, "sessao");
  await expect(page.getByTestId("today-total")).toHaveText("R$ 15,00", { timeout: 20_000 });
  await expect(page.getByTestId("pending-count")).toBeHidden();
});

test("sessão expirada: mantém a fila e pede login da mesma conta", async ({ page, context }) => {
  await login(page, "whisper");
  // Simula expiração total: remove os cookies de sessão (refresh também falha)
  await context.clearCookies();
  setTranscript("sete e cinquenta");
  await recordOnce(page);
  await expect(page.getByText("Sua sessão expirou")).toBeVisible();
  await expect(page.getByTestId("pending-count")).toHaveText(/1 gravação pendente/);
  await page.getByRole("link", { name: /entrar novamente como whisper@e2e.test/ }).click();
  await expect(page.getByLabel("E-mail")).toHaveValue("whisper@e2e.test");
  await page.getByLabel("Senha").fill("senha-e2e-12345");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByTestId("pending-count")).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId("recent-sales")).toContainText("R$ 7,50");
});
