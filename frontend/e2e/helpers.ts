import { expect, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";

export const PASSWORD = "senha-e2e-12345";
const TRANSCRIPT = path.join(__dirname, ".tmp", "transcript.txt");

/** Define o texto que o transcritor mock do backend devolverá ("__FAIL__" = Whisper fora). */
export function setTranscript(text: string) {
  writeFileSync(TRANSCRIPT, text);
}

export async function login(page: Page, user: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(`${user}@e2e.test`);
  await page.getByLabel("Senha").fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Vendas de hoje" })).toBeVisible();
}

/** Toca no microfone, "fala" (mídia falsa do Chromium) e toca de novo para parar. */
export async function recordOnce(page: Page, ms = 1500) {
  // a guarda contra duplo toque ignora toques < 600 ms após o anterior
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "Registrar venda" }).click();
  const stop = page.getByRole("button", { name: "Parar gravação" });
  await expect(stop).toBeVisible();
  await expect(page.getByText("Gravando")).toBeVisible();
  await page.waitForTimeout(ms);
  await stop.click();
  await expect(page.getByRole("button", { name: "Registrar venda" })).toBeVisible();
}

export async function todayTotal(page: Page) {
  return page.getByTestId("today-total");
}

/** Espera o Service Worker controlar a página (necessário para o reload offline). */
export async function waitForServiceWorker(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) {
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  }
}
