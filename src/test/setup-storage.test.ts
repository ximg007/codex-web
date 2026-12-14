import { describe, expect, it } from "vitest";

describe("setup-storage", () => {
  it("installs the same working storage on globalThis and window", () => {
    expect(globalThis.localStorage).toBe(window.localStorage);
    expect(globalThis.sessionStorage).toBe(window.sessionStorage);
    localStorage.setItem("k", "v");
    sessionStorage.setItem("s", 1 as unknown as string);
    expect(localStorage.getItem("k")).toBe("v");
    expect(sessionStorage.getItem("s")).toBe("1");
    expect(localStorage.length).toBe(1);
    expect(localStorage.key(0)).toBe("k");
    localStorage.removeItem("k");
    expect(localStorage.getItem("k")).toBeNull();
  });

  it("gives each test a fresh storage", () => {
    localStorage.setItem("leak", "x");
    sessionStorage.setItem("leak", "x");
  });

  it("does not leak state from the previous test", () => {
    expect(localStorage.getItem("leak")).toBeNull();
    expect(sessionStorage.getItem("leak")).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});
