import { describe, expect, it } from "vitest";
import type { Client } from "./api";
import { clientPatch, parseFee } from "./clientInput";
import { emptyPayment, toPayment } from "./fields";

const client = {
  login: "a@b.com",
  name: "Zé",
  phone: null,
  city: null,
  monthly_fee_cents: 0,
  billing_exempt: true,
  due_date: "2027-01-10",
} as Client;
const same = { login: "a@b.com", name: "Zé", phone: "", city: "", monthly_fee_cents: 0, billing_exempt: true, due_date: "2027-01-10" };

describe("cadastro do cliente", () => {
  it("aceita mensalidade zero (contas antigas)", () => {
    for (const v of ["0,00", "0", "", "0.00"]) expect(parseFee(v)).toBe(0);
    expect(parseFee("50,00")).toBe(5000);
    expect(parseFee("abc")).toBeNull();
  });

  it("edição envia só o que mudou; vencimento apagado vai como ''", () => {
    expect(clientPatch(client, same)).toEqual({});
    expect(clientPatch(client, { ...same, due_date: undefined })).toEqual({ due_date: "" });
    expect(clientPatch({ ...client, due_date: null }, { ...same, due_date: undefined })).toEqual({});
  });
});

it("pagamento de cortesia (0,00) é aceito; valor vazio não", () => {
  expect(toPayment({ ...emptyPayment(), amount: "0,00" }, 5000)).toMatchObject({ months: 1, amount_cents: 0 });
  expect(toPayment({ ...emptyPayment(), amount: " " }, 5000)).toBeNull();
});
