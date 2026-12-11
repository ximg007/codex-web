import { describe, it, expect } from "vitest";
import { cn, formatTime, formatDuration } from "./utils";

describe("cn", () => {
  it("joins class names", () => {
    expect(cn("a", "b", "c")).toBe("a b c");
  });

  it("filters out falsy values", () => {
    expect(cn("a", false, "b", null, undefined, "c")).toBe("a b c");
  });

  it("returns empty string for no classes", () => {
    expect(cn()).toBe("");
  });

  it("returns empty string when all falsy", () => {
    expect(cn(false, null, undefined)).toBe("");
  });
});

describe("formatTime", () => {
  it("returns empty string for null", () => {
    expect(formatTime(null)).toBe("");
  });

  it("returns non-empty string for Unix timestamp 0 (epoch)", () => {
    expect(formatTime(0)).not.toBe("");
  });

  it("returns 'just now' for recent timestamps", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(formatTime(now)).toBe("just now");
  });

  it("returns '5m ago' for 5 minutes ago", () => {
    const fiveMinAgo = Math.floor((Date.now() - 300_000) / 1000);
    expect(formatTime(fiveMinAgo)).toBe("5m ago");
  });

  it("returns '3d ago' for 3 days ago", () => {
    const threeDaysAgo = Math.floor((Date.now() - 259_200_000) / 1000);
    expect(formatTime(threeDaysAgo)).toBe("3d ago");
  });

  it("returns formatted date for timestamps older than a week", () => {
    const oneYearAgo = Math.floor((Date.now() - 31_536_000_000) / 1000);
    const result = formatTime(oneYearAgo);
    // Should be a locale date string like "7/16/2025"
    expect(result).not.toBe("");
    expect(result).not.toMatch(/ago$/);
  });
});

describe("formatDuration", () => {
  it("returns empty string for null", () => {
    expect(formatDuration(null)).toBe("");
  });

  it("returns '500ms' for 500ms", () => {
    expect(formatDuration(500)).toBe("500ms");
  });

  it("returns '1.5s' for 1500ms", () => {
    expect(formatDuration(1500)).toBe("1.5s");
  });

  it("returns '1m 30s' for 90000ms", () => {
    expect(formatDuration(90000)).toBe("1m 30s");
  });

  it("returns '2m 5s' for 125000ms", () => {
    expect(formatDuration(125000)).toBe("2m 5s");
  });
});