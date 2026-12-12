import { describe, it, expect, vi } from "vitest";
import { formatUploadProgress, readFileAsBase64, readFileAsDataUrl } from "./attachments";

describe("attachment upload progress", () => {
  it("formats phased progress labels and clamps ratios", () => {
    expect(formatUploadProgress({ phase: "reading", ratio: 0.454 })).toBe("读取 45%");
    expect(formatUploadProgress({ phase: "sending", ratio: 0.8 })).toBe("上传 80%");
    expect(formatUploadProgress({ phase: "sending", ratio: 1.7 })).toBe("上传 100%");
    expect(formatUploadProgress({ phase: "reading", ratio: -1 })).toBe("读取 0%");
    expect(formatUploadProgress({ phase: "writing", ratio: null })).toBe("写入中…");
  });

  it("reports read progress ending at 1 for base64 reads", async () => {
    const onProgress = vi.fn();
    const file = new File(["hello world"], "a.txt", { type: "text/plain" });
    const b64 = await readFileAsBase64(file, onProgress);
    expect(atob(b64)).toBe("hello world");
    expect(onProgress).toHaveBeenCalled();
    for (const [ratio] of onProgress.mock.calls) {
      expect(ratio).toBeGreaterThanOrEqual(0);
      expect(ratio).toBeLessThanOrEqual(1);
    }
    expect(onProgress.mock.calls.at(-1)?.[0]).toBe(1);
  });

  it("keeps reads working without a progress callback", async () => {
    const file = new File(["x"], "x.png", { type: "image/png" });
    await expect(readFileAsDataUrl(file)).resolves.toMatch(/^data:image\/png;base64,/);
    await expect(readFileAsBase64(file)).resolves.toBe(btoa("x"));
  });
});
