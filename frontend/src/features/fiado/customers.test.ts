import { describe, expect, it } from "vitest";
import { buildCustomers, newCustomerName, recentCustomers, searchCustomers } from "./customers";

const debtor = (name: string, day: number | null, balance_cents = 0) => ({
  id: name,
  name,
  balance_cents,
  last_sale_at: day ? `2026-12-0${day}T10:00:00-03:00` : null,
});
const list = buildCustomers(
  [debtor("Mariana", 1), debtor("João", 4), debtor("Zeca", null), debtor("Álvaro", 3), debtor("Bia", 2)],
  ["joão", "Novo Na Fila"],
);
const names = (l: { name: string }[]) => l.map((c) => c.name);

describe("clientes do fiado", () => {
  it("junta a fila sem repetir o cadastro", () => {
    expect(list).toHaveLength(6);
    expect(list.find((c) => c.name === "João")?.balance_cents).toBe(0);
    expect(list.find((c) => c.name === "Novo Na Fila")?.balance_cents).toBeNull();
  });

  it("recentes: 3 últimos que compraram", () => {
    expect(names(recentCustomers(list))).toEqual(["João", "Álvaro", "Bia"]);
  });

  it("busca ignora maiúsculas, acentos e espaços", () => {
    expect(names(searchCustomers(list, "  JOAO "))).toEqual(["João"]);
    expect(names(searchCustomers(list, "novo   na"))).toEqual(["Novo Na Fila"]);
    expect(names(searchCustomers(list, ""))).toEqual(["Álvaro", "Bia", "João", "Mariana", "Novo Na Fila", "Zeca"]);
  });

  it("oferece cadastro só sem a mesma chave", () => {
    expect(newCustomerName(list, " Ana ")).toBe("Ana"); // existe "Mariana"
    expect(newCustomerName(list, "  JOÃO")).toBeNull();
    expect(newCustomerName(list, "Joao")).toBe("Joao"); // o servidor diferencia acento
    expect(newCustomerName(list, "   ")).toBeNull();
  });
});
