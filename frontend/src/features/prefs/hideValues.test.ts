import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HIDE_VALUES_KEY, readHideValues, subscribeHideValues, writeHideValues } from "./hideValues";

class MemoryStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

describe("preferência ocultar valores", () => {
  let store: MemoryStorage;
  beforeEach(() => {
    store = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: store, addEventListener: () => {}, removeEventListener: () => {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("padrão é visível", () => {
    expect(readHideValues()).toBe(false);
  });

  it("persiste e notifica assinantes", () => {
    const cb = vi.fn();
    const off = subscribeHideValues(cb);
    writeHideValues(true);
    expect(store.getItem(HIDE_VALUES_KEY)).toBe("1");
    expect(readHideValues()).toBe(true);
    writeHideValues(false);
    expect(store.getItem(HIDE_VALUES_KEY)).toBeNull();
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    writeHideValues(true);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("localStorage indisponível não quebra (fica visível)", () => {
    vi.stubGlobal("window", {
      get localStorage() {
        throw new DOMException("bloqueado", "SecurityError");
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    expect(readHideValues()).toBe(false);
    expect(() => writeHideValues(true)).not.toThrow();
  });
});
