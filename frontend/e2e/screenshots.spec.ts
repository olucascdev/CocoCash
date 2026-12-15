// Gera screenshots (360x780) para revisão visual: SCREENSHOTS=1 npx playwright test screenshots
import { expect, test } from "@playwright/test";
import path from "node:path";
import { login, recordOnce, setTranscript } from "./helpers";

const OUT = path.join(__dirname, "..", "..", "docs", "screenshots");

test.skip(!process.env.SCREENSHOTS, "defina SCREENSHOTS=1 para gerar");
test.use({ viewport: { width: 360, height: 780 } });

test("screenshots das telas", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Entrar" })).toBeVisible();
  await page.screenshot({ path: path.join(OUT, "login.png") });

  await login(page, "demo");
  for (const [t, v] of [
    ["quinze reais", "R$ 15,00"],
    ["cinco reais", "R$ 5,00"],
    ["trinta reais", "R$ 30,00"],
    ["sete e cinquenta", "R$ 7,50"],
  ]) {
    setTranscript(t);
    await recordOnce(page, 900);
    await expect(page.getByTestId("receipt")).toContainText(v);
  }
  setTranscript("vendi um litro");
  await recordOnce(page, 900);
  await expect(page.getByTestId("voice-feedback")).toContainText("Precisa revisar");
  await page.getByRole("button", { name: "Depois" }).click();
  await expect(page.getByTestId("today-total")).toHaveText("R$ 57,50");
  await page.screenshot({ path: path.join(OUT, "inicio.png"), fullPage: true });
  await page.getByRole("button", { name: "Ocultar valores" }).click();
  await expect(page.getByTestId("today-total")).toContainText("••••");
  await page.screenshot({ path: path.join(OUT, "inicio-oculto.png") });
  await page.getByRole("button", { name: "Mostrar valores" }).click();

  setTranscript("dez reais");
  await recordOnce(page, 900);
  await expect(page.getByTestId("receipt")).toContainText("R$ 10,00");
  await page.getByTestId("receipt").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, "inicio-recibo.png") });

  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "Registrar venda" }).click();
  await expect(page.getByText("Gravando")).toBeVisible();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT, "inicio-gravando.png") });
  await page.getByRole("button", { name: "Cancelar" }).click();

  await page.getByRole("link", { name: "Relatórios" }).click();
  await expect(page.getByTestId("report-total")).toHaveText("R$ 67,50");
  await page.screenshot({ path: path.join(OUT, "relatorios-dia.png"), fullPage: true });
  await page.getByRole("tab", { name: "Semana" }).click();
  await expect(page.getByTestId("report-daily")).toBeVisible();
  await page.screenshot({ path: path.join(OUT, "relatorios-semana.png"), fullPage: true });

  await page.getByRole("link", { name: "Histórico", exact: true }).click();
  await expect(page.getByTestId("reviews-list")).toBeVisible();
  await page.screenshot({ path: path.join(OUT, "historico.png"), fullPage: true });

  await page.getByTestId("sales-history").getByRole("button", { name: /Editar venda de R\$ 15,00/ }).click();
  await expect(page.getByRole("dialog", { name: "Editar venda" })).toBeVisible();
  await page.screenshot({ path: path.join(OUT, "editar-venda.png") });
});
