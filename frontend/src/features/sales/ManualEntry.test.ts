// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MAX_SALE_CENTS } from "@/lib/format";
import { ManualEntry, centsFromTyped, manualAmountError } from "./ManualEntry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("centsFromTyped (entrada de maquininha)", () => {
  it.each([
    ["R$ 0,001", 1],
    ["R$ 0,011", 11],
    ["R$ 0,015", 15],
    ["R$ 15,001", 15001],
    ["R$ 15,0", 150],
    ["R$ 0,0", 0],
    ["", 0],
    ["1500", 1500],
    ["R$ 1.234,567", 1234567],
  ])("%j → %i centavos", (text, cents) => {
    expect(centsFromTyped(text)).toBe(cents);
  });

  it("recusa mais de 9 dígitos", () => {
    expect(centsFromTyped("R$ 9.999.999,991")).toBeNull();
  });

  it("devolve sempre inteiro", () => {
    expect(Number.isInteger(centsFromTyped("R$ 12,345"))).toBe(true);
  });
});

describe("manualAmountError", () => {
  it("bloqueia zero e acima do máximo", () => {
    expect(manualAmountError(0)).toMatch(/maior que R\$ 0,00/);
    expect(manualAmountError(MAX_SALE_CENTS + 1)).toMatch(/máximo.*R\$ 10\.000,00/);
  });
  it("aceita de 1 centavo até o máximo", () => {
    expect(manualAmountError(1)).toBeNull();
    expect(manualAmountError(MAX_SALE_CENTS)).toBeNull();
  });
});

describe("<ManualEntry>", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    // jsdom não implementa <dialog>.showModal/close.
    const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal(): void; close(): void };
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    proto.close = function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(props: { onClose?: () => void; onSubmit?: (c: number) => Promise<void> } = {}) {
    const onClose = props.onClose ?? vi.fn();
    const onSubmit = props.onSubmit ?? vi.fn(async () => {});
    act(() => root.render(createElement(ManualEntry, { open: true, onClose, onSubmit })));
    return { onClose, onSubmit };
  }

  const input = () => container.querySelector<HTMLInputElement>('[data-testid="manual-amount"]')!;
  const submitBtn = () => container.querySelector<HTMLButtonElement>('[data-testid="manual-submit"]')!;

  function setValue(v: string) {
    const el = input();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  /** Simula um dígito digitado no fim do campo. */
  const type = (digits: string) => {
    for (const d of digits) setValue(input().value + d);
  };
  /** Simula backspace no fim do campo. */
  const backspace = () => setValue(input().value.slice(0, -1));

  it("abre com R$ 0,00, título, teclado numérico e Registrar desabilitado", () => {
    render();
    expect(container.textContent).toContain("Digitar valor da venda");
    expect(input().value).toBe("R$ 0,00");
    expect(input().getAttribute("inputmode")).toBe("numeric");
    expect(submitBtn().disabled).toBe(true);
    expect(document.activeElement).toBe(input());
  });

  it("dígitos entram pelos centavos: 1 → 0,01; 15 → 0,15; 1500 → 15,00", () => {
    render();
    type("1");
    expect(input().value).toBe("R$ 0,01");
    type("5");
    expect(input().value).toBe("R$ 0,15");
    type("00");
    expect(input().value).toBe("R$ 15,00");
    expect(submitBtn().textContent).toBe("Registrar R$ 15,00");
    expect(submitBtn().disabled).toBe(false);
  });

  it("backspace apaga o último dígito até voltar a zero (e bloqueia)", () => {
    render();
    type("1500");
    backspace();
    expect(input().value).toBe("R$ 1,50");
    backspace();
    backspace();
    expect(input().value).toBe("R$ 0,01");
    backspace();
    expect(input().value).toBe("R$ 0,00");
    expect(submitBtn().disabled).toBe(true);
    expect(container.textContent).toContain("Digite um valor maior que R$ 0,00.");
  });

  it("ignora caracteres que não são dígitos", () => {
    render();
    type("1a2");
    expect(input().value).toBe("R$ 0,12");
  });

  it("acima de R$ 10.000,00 desabilita e mostra mensagem; exatamente o máximo é aceito", () => {
    render();
    type("1000000");
    expect(input().value).toBe("R$ 10.000,00");
    expect(submitBtn().disabled).toBe(false);
    type("0");
    expect(input().value).toBe("R$ 100.000,00");
    expect(submitBtn().disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("O valor máximo de uma venda é R$ 10.000,00.");
  });

  it("chama onSubmit com centavos inteiros e fecha quando resolve", async () => {
    const { onSubmit, onClose } = render();
    type("1550");
    await act(async () => submitBtn().click());
    expect(onSubmit).toHaveBeenCalledWith(1550);
    expect(Number.isInteger((onSubmit as ReturnType<typeof vi.fn>).mock.calls[0][0])).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("mostra carregando durante o envio e erro se rejeitar (sem fechar)", async () => {
    let reject!: (e: Error) => void;
    const onSubmit = vi.fn(() => new Promise<void>((_, r) => (reject = r)));
    const { onClose } = render({ onSubmit });
    type("700");
    await act(async () => submitBtn().click());
    expect(submitBtn().getAttribute("aria-busy")).toBe("true");
    expect(submitBtn().textContent).toContain("Registrando");
    await act(async () => reject(new Error("Em breve")));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Não foi possível registrar: Em breve");
    expect(submitBtn().disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Cancelar e Esc fecham", () => {
    const { onClose } = render();
    const cancel = [...container.querySelectorAll("button")].find((b) => b.textContent === "Cancelar")!;
    act(() => cancel.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => {
      container.querySelector("dialog")!.dispatchEvent(new Event("cancel", { cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("clique no fundo fecha; clique dentro da folha não", () => {
    const { onClose } = render();
    act(() => input().click());
    expect(onClose).not.toHaveBeenCalled();
    act(() => container.querySelector("dialog")!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
