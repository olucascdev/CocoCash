import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("duas abas: trocar de conta numa atualiza a outra", async ({ page, context }) => {
  await login(page, "sessao");
  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "Ajustes" }).click();
  await other.getByRole("button", { name: "Sair" }).click();
  // a primeira aba sai junto
  await expect(page.getByRole("button", { name: "Entrar" })).toBeVisible();
  await login(other, "outro");
  await page.getByRole("button", { name: "Ajustes" }).waitFor();
  await page.getByRole("button", { name: "Ajustes" }).click();
  await expect(page.getByRole("dialog")).toContainText("outro@e2e.test");
});
