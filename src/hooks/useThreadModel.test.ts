import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { readDefaultModel, useThreadModel, writeDefaultModel } from "./useThreadModel";

const THREADS_KEY = "codex-web:thread-models";
const DEFAULT_KEY = "codex-web:default-model";
const ASTRA = { model: "experiential/gpt-6.3-astra:free", modelProvider: "magpie" };
const LUNA = { model: "auto/gpt-6-luna", modelProvider: "magpie" };
const NEON = { model: "auto/gemini-4-neon", modelProvider: "magpie" };

describe("useThreadModel delisted models", () => {
  beforeEach(() => localStorage.clear());

  it("ignores and purges a stored thread preference for a hidden model", () => {
    localStorage.setItem(THREADS_KEY, JSON.stringify({ t1: ASTRA, t2: LUNA }));
    const { result } = renderHook(() => useThreadModel("t1", NEON));
    expect(result.current.selected).toEqual(NEON);
    expect(JSON.parse(localStorage.getItem(THREADS_KEY)!)).toEqual({ t2: LUNA });
  });

  it("refuses to select or persist a hidden model", () => {
    const { result } = renderHook(() => useThreadModel("t3", NEON));
    act(() => result.current.setSelected(ASTRA));
    expect(result.current.selected).toEqual(NEON);
    expect(localStorage.getItem(THREADS_KEY)).toBeNull();
  });

  it("clears a hidden global default", () => {
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(ASTRA));
    expect(readDefaultModel()).toBeNull();
    expect(localStorage.getItem(DEFAULT_KEY)).toBeNull();
    writeDefaultModel(ASTRA);
    expect(localStorage.getItem(DEFAULT_KEY)).toBeNull();
    writeDefaultModel(LUNA);
    expect(readDefaultModel()).toEqual(LUNA);
  });
});
