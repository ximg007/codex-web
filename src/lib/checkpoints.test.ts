import { describe, it, expect, vi, afterEach } from "vitest";
import {
  CheckpointConflictError,
  restoreWorkspaceCheckpoint,
} from "./checkpoints";

describe("checkpoints client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("throws CheckpointConflictError with conflicts list on HTTP 409", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({
          error: "检测到手动修改冲突",
          code: "RESTORE_CONFLICT",
          conflicts: ["src/a.ts", "src/b.ts"],
        }),
      }),
    );

    await expect(
      restoreWorkspaceCheckpoint("ckpt-1", { conflictMode: "abort" }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof CheckpointConflictError &&
        err.status === 409 &&
        err.conflicts.join(",") === "src/a.ts,src/b.ts"
      );
    });
  });

  it("forwards paths and conflictMode and returns skippedConflicts / backedUpFiles", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        restored: true,
        checkpoint: { checkpointId: "ckpt-1" },
        backupCheckpoint: { checkpointId: "ckpt-backup" },
        filesRestored: 1,
        filesDeleted: 0,
        skippedConflicts: ["src/a.ts"],
        backedUpFiles: [],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await restoreWorkspaceCheckpoint("ckpt-1", {
      paths: ["src/b.ts"],
      conflictMode: "skip_conflicts",
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/gateway/checkpoints/ckpt-1/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths: ["src/b.ts"], conflictMode: "skip_conflicts" }),
    });
    expect(result.skippedConflicts).toEqual(["src/a.ts"]);
  });
});
