import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  formatBRL,
  formatTime,
  isoWithOffset,
  localDateISO,
  parseBRLInput,
} from "./format";

describe("formatBRL", () => {
  it.each([
    [0, "R$ 0,00"],
    [5, "R$ 0,05"],
    [50, "R$ 0,50"],
    [1500, "R$ 15,00"],
    [705, "R$ 7,05"],
    [123456, "R$ 1.234,56"],
    [1000000, "R$ 10.000,00"],
    [123456789, "R$ 1.234.567,89"],
    [-500, "-R$ 5,00"],
  ])("%i → %s", (cents, out) => {
    expect(formatBRL(cents)).toBe(out);
  });

  it("rejeita não-inteiros", () => {
    expect(formatBRL(1.5)).toBe("R$ —");
    expect(formatBRL(Number.NaN)).toBe("R$ —");
  });
});

describe("parseBRLInput (sem float)", () => {
  it.each([
    ["15", 1500],
    ["15,00", 1500],
    ["15,5", 1550],
    ["7,05", 705],
    ["R$ 7,50", 750],
    ["r$7,50", 750],
    ["7.50", 750],
    ["0,50", 50],
    [",50", 50],
    ["1.234,56", 123456],
    ["1.234", 123400],
    ["10.000,00", 1000000],
    [" 30 ", 3000],
    ["15,", 1500],
    // caso clássico de erro de float: 0.1+0.2 / 1.005*100
    ["1,005", null],
    ["0,29", 29],
    ["1,15", 115],
    ["4,35", 435],
  ])("%s → %s", (input, cents) => {
    expect(parseBRLInput(input)).toBe(cents);
  });

  it.each(["", "abc", "0", "0,00", "-5", ",", "15,123", "1,2,3", "12.34.56", "1.23,00", "10.000,01", "99999999999"])(
    "inválido: %s",
    (input) => {
      expect(parseBRLInput(input)).toBeNull();
    },
  );

  it("respeita limite configurável", () => {
    expect(parseBRLInput("100", 5000)).toBeNull();
    expect(parseBRLInput("50", 5000)).toBe(5000);
  });
});

describe("datas no fuso do negócio", () => {
  it("localDateISO usa America/Sao_Paulo (UTC 02:30 ainda é o dia anterior)", () => {
    expect(localDateISO(new Date("2026-12-15T02:30:00Z"))).toBe("2026-12-14");
    expect(localDateISO(new Date("2026-12-15T03:00:00Z"))).toBe("2026-12-15");
  });

  it("formatTime em horário local", () => {
    expect(formatTime("2026-12-14T19:10:00.000Z")).toBe("16:10");
  });

  it("addDays/addMonths em datas de calendário", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-01");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-01");
  });

  it("isoWithOffset tem offset explícito e é o mesmo instante", () => {
    const d = new Date("2026-12-14T19:10:00.123Z");
    const s = isoWithOffset(d);
    expect(s).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/);
    expect(Date.parse(s)).toBe(d.getTime());
  });
});

describe("média diária", () => {
  it("divideCentsHalfUp arredonda meio para cima sem float", async () => {
    const { divideCentsHalfUp } = await import("./format");
    expect(divideCentsHalfUp(125000, 7)).toBe(17857); // 1785,714… → 178,57
    expect(divideCentsHalfUp(5000, 3)).toBe(1667);
    expect(divideCentsHalfUp(5, 2)).toBe(3);
    expect(divideCentsHalfUp(0, 5)).toBe(0);
    expect(divideCentsHalfUp(100, 0)).toBe(0);
  });
  it("daysBetween conta dias de calendário", async () => {
    const { daysBetween } = await import("./format");
    expect(daysBetween("2026-12-14", "2026-12-21")).toBe(7);
    expect(daysBetween("2026-02-01", "2026-03-01")).toBe(28);
    expect(daysBetween("2026-10-31", "2026-11-01")).toBe(1);
  });
});
