import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { EvolutionInbox } from "./EvolutionInbox";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("EvolutionInbox", () => {
  it("renders candidates and episodes, previews diff, and applies a candidate on click", async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("/api/gateway/candidates") && (!init || !init.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                candidateId: "cand-1",
                kind: "skill",
                sourceEpisodeIds: ["ep-1", "ep-2"],
                targetPath: "~/.local/share/codex/skills/evolved-test/SKILL.md",
                diffOrContent: "# Distilled Skill\nRun narrow tests first.",
                evalScore: { estimatedRetriesAddressed: 4, recommendation: "promote" },
                status: "draft",
                createdAt: Date.now(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.startsWith("/api/gateway/episodes")) {
        return new Response(
          JSON.stringify({
            episodes: [
              {
                episodeId: "ep-1",
                runId: "r-1",
                threadId: "t-1",
                cwd: "/repo",
                intentSummary: "Fix gateway reconnect race",
                toolCount: 3,
                retryCount: 2,
                approvalCount: 1,
                compacted: false,
                diffFilesCount: 2,
                outcome: "success",
                frictionTags: ["tool_retry_loop"],
                evidenceGaps: [],
                createdAt: Date.now(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.includes("/candidates/cand-1/apply")) {
        return new Response(
          JSON.stringify({ writtenPath: "/Users/adisonlau/.local/share/codex/skills/evolved-test/SKILL.md" }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<EvolutionInbox />);

    await waitFor(() => expect(screen.getByText("Fix gateway reconnect race")).toBeTruthy());
    expect(screen.getByText("tool_retry_loop")).toBeTruthy();
    expect(screen.getByText(/4 retries addressed/)).toBeTruthy();

    // Expand preview
    fireEvent.click(screen.getByText("~/.local/share/codex/skills/evolved-test/SKILL.md"));
    expect(screen.getByText(/Run narrow tests first/)).toBeTruthy();

    // Apply candidate
    fireEvent.click(screen.getByText("Apply"));
    await waitFor(() =>
      expect(screen.getByText(/Applied and written to/)).toBeTruthy(),
    );
  });
});
