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
    expect(screen.getByText(/覆盖 4 次重试/)).toBeTruthy();

    // Expand preview
    fireEvent.click(screen.getByText("~/.local/share/codex/skills/evolved-test/SKILL.md"));
    expect(screen.getByText(/Run narrow tests first/)).toBeTruthy();

    // Apply candidate
    fireEvent.click(screen.getByText("应用"));
    await waitFor(() =>
      expect(screen.getByText(/已应用并写入/)).toBeTruthy(),
    );
  });

  it("renders P13 telemetry KPI strip and candidate A/B comparison badge", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.startsWith("/api/gateway/telemetry")) {
        return new Response(
          JSON.stringify({
            generatedAt: Date.now(),
            runs: { total: 10, completed: 8, failed: 2, interrupted: 0, successRate: 0.8 },
            tokens: {
              totalInputTokens: 100000,
              totalCachedInputTokens: 70000,
              totalOutputTokens: 12000,
              totalReasoningTokens: 3000,
              cacheHitRate: 0.7,
            },
            episodes: {
              total: 10,
              totalToolCalls: 40,
              totalRetries: 4,
              compactedEpisodes: 2,
              retryRate: 0.1,
              compactionRate: 0.2,
              topFrictionTags: [{ tag: "tool_retry_loop", count: 4 }],
            },
            approvals: {
              total: 8,
              declinedCount: 2,
              policyResolvedCount: 4,
              declineRate: 0.25,
              topApprovalMethods: [],
            },
          }),
          { status: 200 },
        );
      }
      if (u.startsWith("/api/gateway/candidates")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                candidateId: "cand-ab",
                kind: "policy",
                sourceEpisodeIds: ["ep-1"],
                targetPath: "policy://allow-git-status",
                diffOrContent: '{"name":"Allow git status"}',
                evalScore: {
                  recommendation: "promote",
                  abComparison: {
                    baseline: { totalApprovals: 4, totalRetries: 2, compactionEpisodes: 0, frictionScore: 8 },
                    treatment: { projectedApprovals: 0, projectedRetries: 2, projectedCompactions: 0, projectedFrictionScore: 4 },
                    delta: { approvalsDelta: -4, retriesDelta: 0, compactionsDelta: 0, frictionReductionPct: 50, riskFlags: [] },
                  },
                },
                status: "verified",
                createdAt: Date.now(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.startsWith("/api/gateway/episodes")) {
        return new Response(JSON.stringify({ episodes: [] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<EvolutionInbox />);

    await waitFor(() => expect(screen.getByText("闭环效能观测")).toBeTruthy());
    expect(screen.getByText("70%")).toBeTruthy();
    expect(screen.getByText("80%")).toBeTruthy();
    expect(screen.getByText("10%")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
    expect(screen.getByText(/A\/B 摩擦 8 → 4 \(↓50%\)/)).toBeTruthy();
  });
});
