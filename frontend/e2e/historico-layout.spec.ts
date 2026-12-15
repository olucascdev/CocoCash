// Linha do histórico em telas estreitas: venda MANUAL + CANCELADA (a combinação
// mais longa) não pode gerar rolagem horizontal nem empurrar o "Ver" para fora.
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

for (const width of [320, 360, 390]) {
  test(`histórico ${width}px: manual cancelada sem rolagem lateral e "Ver" dentro da tela`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await login(page, `hist${width}`);
    await expect(page.getByTestId("today-total")).toHaveText(/^R\$ \d/);

    // Maior valor possível (R$ 10.000,00) para o texto mais largo.
    await page.getByTestId("manual-open").click();
    await page.getByTestId("manual-amount").pressSequentially("1000000");
    await page.getByTestId("manual-submit").click();
    const receipt = page.getByTestId("receipt");
    await expect(receipt).toContainText("R$ 10.000,00");
    await receipt.getByRole("button", { name: "Desfazer" }).click();
    await page.getByRole("dialog", { name: "Desfazer venda" }).getByRole("button", { name: "Sim, cancelar venda" }).click();
    await expect(receipt).toContainText("Venda desfeita");

    await page.getByRole("link", { name: "Histórico", exact: true }).click();
    await page.getByLabel("Situação").selectOption("canceled");
    const row = page.getByTestId("sale-row").filter({ hasText: "Cancelada" }).filter({ hasText: "Manual" }).first();
    await expect(row).toBeVisible();

    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

    const ver = row.getByRole("button", { name: /^Ver venda de R\$ 10\.000,00/ });
    await expect(ver).toBeInViewport({ ratio: 1 });
    const box = (await ver.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(clientWidth);
    expect(box.height).toBeGreaterThanOrEqual(44);
    // Centralizado verticalmente na linha.
    const rowBox = (await row.boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - (rowBox.y + rowBox.height / 2))).toBeLessThan(3);
  });
}
