import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("proxy /api (D-17)", () => {
  it("backend sem resposta em 110 s → 504 upstream_timeout retryable e fetch abortado", async () => {
    vi.useFakeTimers();
    process.env.BACKEND_INTERNAL_URL = "http://backend.test";
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_u: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise((_r, reject) =>
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
        );
      }),
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const p = GET(new NextRequest("http://app.test/api/v1/voice/123"));
    await vi.advanceTimersByTimeAsync(109_000);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    const res = await p;
    expect(signal?.aborted).toBe(true);
    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body.error).toEqual(expect.objectContaining({ code: "upstream_timeout", retryable: true }));
  });
});
