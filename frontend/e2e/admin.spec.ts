import { expect, test } from "@playwright/test";
import { PASSWORD } from "./helpers";

const PHONE = "11987654321";

test("admin cria cliente vencido, cliente fica bloqueado, pagamento libera", async ({ browser }) => {
  const csp: string[] = [];
  const newPage = async () => {
    const page = await (await browser.newContext()).newPage();
    page.on("console", (m) => m.text().includes("Content Security Policy") && csp.push(m.text()));
    return page;
  };
  const signIn = async (page: Awaited<ReturnType<typeof newPage>>, login: string, password: string) => {
    await page.goto("/login");
    await page.getByLabel("E-mail ou telefone").fill(login);
    await page.getByLabel("Senha").fill(password);
    await page.getByRole("button", { name: "Entrar" }).click();
  };

  // Admin: o app abre o painel sozinho
  const admin = await newPage();
  await signIn(admin, "admin@e2e.test", PASSWORD);
  await expect(admin.getByRole("heading", { name: "Visão geral" })).toBeVisible();
  await admin.getByRole("link", { name: "Clientes", exact: true }).click();
  await admin.getByRole("link", { name: "Novo cliente" }).click();
  await admin.getByLabel("E-mail ou telefone (login)").fill("(11) 98765-4321");
  await admin.getByLabel("Nome").fill("Banca do Zé");
  await admin.getByLabel("Mensalidade").fill("50,00");
  await admin.getByLabel("Vencimento").fill("2020-01-10");
  await admin.getByRole("button", { name: "Criar cliente" }).click();
  const reveal = admin.getByTestId("password-reveal");
  const password = (await reveal.locator("p.select-all").innerText()).trim();
  expect(password).toMatch(/^.{4}-.{4}-.{4}$/);
  await reveal.getByRole("button", { name: "Concluir" }).click();
  await expect(reveal).toBeHidden();
  await expect(admin.getByTestId("client-status")).toHaveText("Vencido");

  // Nada do admin fica no aparelho
  const stored = await admin.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open("cococash");
        open.onsuccess = async () => {
          const out: unknown[] = [];
          for (const store of ["meta", "cache"]) {
            await new Promise<void>((done) => {
              const req = open.result.transaction(store).objectStore(store).getAll();
              req.onsuccess = () => {
                out.push(...req.result);
                done();
              };
            });
          }
          resolve(JSON.stringify(out));
        };
      }),
  );
  expect(stored).toBe("[]");

  // Cliente: entra por telefone, bloqueado
  const client = await newPage();
  await signIn(client, PHONE, password);
  await expect(client.getByTestId("account-notice")).toContainText("Conta bloqueada");
  await expect(client.getByTestId("manual-open")).toBeDisabled();
  await expect(client.getByRole("button", { name: "Falar valor" })).toBeDisabled();
  await expect(client.getByRole("button", { name: /Pix/ })).toHaveCount(0);
  await expect(client.getByRole("link", { name: "Falar com o responsável" })).toHaveAttribute(
    "href",
    "https://api.whatsapp.com/send/?phone=5511999999999&text&type=phone_number&app_absent=0",
  );

  // Pagamento de 1 mês, com prévia do vencimento
  await admin.getByRole("button", { name: "Registrar pagamento" }).click();
  const dialog = admin.getByRole("dialog", { name: "Registrar pagamento" });
  await expect(dialog.getByLabel("Valor recebido")).toHaveValue("50,00");
  await expect(dialog.getByTestId("due-preview")).toContainText("Novo vencimento");
  // Sem rede: o diálogo fica e o reenvio usa o MESMO id (não duplica)
  const ids: string[] = [];
  await admin.route("**/api/v1/admin/clients/**", (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.url().endsWith("/payments")) ids.push(req.postDataJSON().id);
    return route.abort();
  });
  const confirm = dialog.getByRole("button", { name: "Confirmar pagamento" });
  await confirm.click();
  await expect(dialog).toContainText("Confira a lista");
  await confirm.click();
  await expect.poll(() => ids.length).toBe(2);
  expect(ids[1]).toBe(ids[0]);
  await admin.unroute("**/api/v1/admin/clients/**");
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(admin.getByTestId("client-status")).toHaveText("Em dia");
  await expect(admin.getByTestId("payments")).toContainText("R$ 50,00");

  await client.reload();
  await expect(client.getByTestId("manual-open")).toBeEnabled();
  await expect(client.getByTestId("account-notice")).toBeHidden();

  // Senha nova derruba a sessão do cliente
  await admin.getByRole("button", { name: "Nova senha" }).click();
  await admin.getByRole("button", { name: "Gerar nova senha" }).click();
  await expect(admin.getByTestId("password-reveal")).toBeVisible();
  await client.reload();
  await expect(client.getByText("Sua sessão expirou")).toBeVisible();

  expect(csp).toEqual([]);
});
