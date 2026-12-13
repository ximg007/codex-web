import { mkdirSync, writeFileSync } from "node:fs";
import { isPolicyResolution } from "./control-contracts.mjs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep, basename } from "node:path";

const TOOL_ITEM_TYPES = new Set([
  "commandExecution",
  "mcpToolCall",
  "fileChange",
  "dynamicToolCall",
  "webSearch",
]);

const SAFE_READONLY_COMMAND_PREFIXES = [
  { key: "git-status", regex: "^git\\s+(status|diff|log)(\\s|$)", label: "Allow git read-only inspection" },
  { key: "npm-test", regex: "^(npm|pnpm|yarn)\\s+(test|run\\s+test|run\\s+build|run\\s+verify:contract)(\\s|$)", label: "Allow project test & build verification" },
  { key: "vitest", regex: "^(npx\\s+)?vitest\\s+run(\\s|$)", label: "Allow vitest verification runs" },
  { key: "rg", regex: "^rg\\s+", label: "Allow ripgrep codebase search" },
];

function slugify(value, fallback = "workflow") {
  const cleaned = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || fallback;
}

function extractCommandText(params) {
  if (!params || typeof params !== "object") return "";
  if (typeof params.command === "string") return params.command.trim();
  if (Array.isArray(params.command)) return params.command.join(" ").trim();
  if (typeof params.parsedCmd === "string") return params.parsedCmd.trim();
  return "";
}

function extractTextFromUserItem(item) {
  if (!item || typeof item !== "object") return "";
  if (Array.isArray(item.content)) {
    return item.content
      .map((part) => (part && typeof part === "object" && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join(" ")
      .trim();
  }
  if (typeof item.text === "string") return item.text.trim();
  return "";
}

function isPathInsideRoot(targetPath, rootDir) {
  const normalizedRoot = resolve(rootDir);
  const normalizedTarget = resolve(targetPath);
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(normalizedRoot + sep);
}

export function resolveDefaultSkillsRoot() {
  if (process.env.CODEX_WEB_SKILLS_ROOT) {
    return process.env.CODEX_WEB_SKILLS_ROOT;
  }
  const codexHome = process.env.CODEX_HOME || join(homedir(), ".local", "share", "codex");
  return join(codexHome, "skills");
}

export function resolveDefaultMemoryNotesRoot() {
  if (process.env.CODEX_WEB_MEMORY_NOTES_ROOT) {
    return process.env.CODEX_WEB_MEMORY_NOTES_ROOT;
  }
  return join(homedir(), ".local", "share", "codex-web", "memory-notes");
}

/**
 * Evidence-bounded EpisodeExtractor inspired by Better Harness:
 * Only summarizes what was actually observed in Gateway WAL events and explicitly
 * annotates missing telemetry in `evidenceGaps`.
 */
export class EpisodeExtractor {
  constructor({ store, onEpisode = null }) {
    this.store = store;
    this.onEpisode = onEpisode;
  }

  extractForRun(runId, { fallbackIntent = null, fallbackCwd = null } = {}) {
    const run = this.store.getRun(runId);
    if (!run) return null;

    const events = this.store.listEventsByRun(runId);
    const approvals = this.store.listApprovalsByRun(runId);
    const evidenceGaps = [];

    let intentSummary = fallbackIntent ? String(fallbackIntent).trim() : "";
    let cwd = fallbackCwd || null;
    let toolCount = 0;
    let retryCount = 0;
    let compacted = false;
    const changedFiles = new Set();
    const seenCommands = new Map();

    for (const ev of events) {
      const payload = ev.payload && typeof ev.payload === "object" ? ev.payload : null;
      if (!payload) continue;

      if (!cwd && typeof payload.cwd === "string" && payload.cwd) {
        cwd = payload.cwd;
      }

      if (ev.kind === "thread/compacted") {
        compacted = true;
      }

      if (ev.kind === "turn/diff/updated" && Array.isArray(payload.files)) {
        for (const f of payload.files) {
          if (typeof f === "string") changedFiles.add(f);
          else if (f && typeof f.path === "string") changedFiles.add(f.path);
        }
      }

      if (ev.kind === "item/started" || ev.kind === "item/completed") {
        const item = payload.item && typeof payload.item === "object" ? payload.item : null;
        if (!item) continue;

        if (!intentSummary && item.type === "userMessage") {
          const text = extractTextFromUserItem(item);
          if (text) intentSummary = text.slice(0, 240);
        }

        if (ev.kind === "item/completed" && TOOL_ITEM_TYPES.has(item.type)) {
          toolCount += 1;

          if (item.type === "commandExecution") {
            const exitCode = typeof item.exitCode === "number" ? item.exitCode : 0;
            const statusStr = typeof item.status === "string" ? item.status : "";
            const cmd = extractCommandText(item);
            if (exitCode !== 0 || statusStr === "failed" || statusStr === "error") {
              retryCount += 1;
            } else if (cmd) {
              const prevCount = seenCommands.get(cmd) || 0;
              seenCommands.set(cmd, prevCount + 1);
              if (prevCount >= 1) retryCount += 1;
            }
          } else if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
            if (item.status === "failed" || item.error) {
              retryCount += 1;
            }
          } else if (item.type === "fileChange" && Array.isArray(item.changes)) {
            for (const change of item.changes) {
              if (change && typeof change.path === "string") {
                changedFiles.add(change.path);
              }
            }
          }
        }
      }
    }

    if (!intentSummary) {
      intentSummary = `Run ${run.runId.slice(0, 8)} on thread ${run.threadId.slice(0, 8)}`;
      evidenceGaps.push("intent_text_unobserved");
    }
    if (!cwd) {
      evidenceGaps.push("cwd_unobserved");
    }
    if (events.length === 0) {
      evidenceGaps.push("no_run_events_captured");
    }

    const approvalCount = approvals.length;
    const outcome =
      run.status === "completed"
        ? "success"
        : run.status === "failed"
          ? "failed"
          : run.status === "interrupted" || run.status === "budget_exceeded"
            ? "interrupted"
            : "unknown";

    const frictionTags = [];
    if (approvalCount >= 2) frictionTags.push("high_approval_friction");
    if (retryCount >= 2) frictionTags.push("tool_retry_loop");
    if (compacted) frictionTags.push("context_compaction");
    if (run.status === "budget_exceeded") frictionTags.push("budget_exceeded");
    if (outcome === "failed") frictionTags.push("run_failed");
    if (changedFiles.size >= 3) frictionTags.push("multi_file_workflow");

    const episode = this.store.recordEpisode({
      episodeId: `ep-${run.runId}`,
      runId: run.runId,
      threadId: run.threadId,
      cwd,
      intentSummary,
      toolCount,
      retryCount,
      approvalCount,
      compacted,
      diffFilesCount: changedFiles.size,
      outcome,
      frictionTags,
      evidenceGaps,
    });

    if (episode && typeof this.onEpisode === "function") {
      this.onEpisode(episode);
    }
    return episode;
  }
}

/**
 * EvolutionDistiller: Clusters observed episodes into gated `draft` candidates
 * (`policy`, `skill`, `memory`), performs offline replay evaluation, and enforces
 * strict explicit approval + path sandboxing before any disk or policy mutation.
 */
export class EvolutionDistiller {
  constructor({
    store,
    skillsRoot = resolveDefaultSkillsRoot(),
    memoryNotesRoot = resolveDefaultMemoryNotesRoot(),
    onCandidate = null,
  }) {
    this.store = store;
    this.skillsRoot = resolve(skillsRoot);
    this.memoryNotesRoot = resolve(memoryNotesRoot);
    this.onCandidate = onCandidate;
  }

  hasExistingCandidateForTarget(targetPath) {
    const existing = this.store.listEvolutionCandidates();
    return existing.some(
      (item) =>
        item.targetPath === targetPath &&
        (item.status === "draft" || item.status === "verified" || item.status === "applied"),
    );
  }

  distill({ cwd = null, minEpisodes = 2 } = {}) {
    const threshold = Math.max(1, Number(minEpisodes) || 2);
    const episodes = this.store.searchEpisodes({ cwd, limit: 100 });
    const created = [];

    if (episodes.length < threshold) {
      return { created, scannedEpisodes: episodes.length };
    }

    // 1. Policy distillation: recurring human-approved safe commands -> deterministic allow rule
    const approvals = this.store.listRecentApprovals({ limit: 300 });
    const approvedByPattern = new Map();
    for (const approval of approvals) {
      if (approval.status !== "resolved") continue;
      if (isPolicyResolution(approval.resolvedBy)) continue;
      const decision = approval.resolution?.result?.decision ?? approval.resolution?.decision;
      if (decision !== "accept" && decision !== "acceptForSession") continue;
      const cmd = extractCommandText(approval.params);
      if (!cmd) continue;
      for (const preset of SAFE_READONLY_COMMAND_PREFIXES) {
        if (new RegExp(preset.regex, "i").test(cmd)) {
          const bucket = approvedByPattern.get(preset.key) || { preset, approvals: [], runIds: new Set() };
          bucket.approvals.push(approval);
          if (approval.runId) bucket.runIds.add(approval.runId);
          approvedByPattern.set(preset.key, bucket);
          break;
        }
      }
    }

    for (const [key, bucket] of approvedByPattern.entries()) {
      if (bucket.approvals.length < threshold) continue;
      const targetPath = `policy://auto-allow-${key}`;
      if (this.hasExistingCandidateForTarget(targetPath)) continue;

      const rulePayload = {
        ruleId: `evolved-allow-${key}`,
        name: bucket.preset.label,
        scope: "all",
        method: "item/commandExecution/requestApproval",
        cwdPrefix: cwd || null,
        commandRegex: bucket.preset.regex,
        action: "allow",
        priority: 50,
        enabled: true,
      };
      const sourceEpisodeIds = episodes
        .filter((ep) => bucket.runIds.has(ep.runId))
        .map((ep) => ep.episodeId);

      const candidate = this.store.createEvolutionCandidate({
        kind: "policy",
        sourceEpisodeIds: sourceEpisodeIds.length ? sourceEpisodeIds : episodes.slice(0, 5).map((e) => e.episodeId),
        targetPath,
        diffOrContent: JSON.stringify(rulePayload, null, 2),
        evalScore: {
          evaluatedEpisodes: episodes.length,
          matchedEpisodes: sourceEpisodeIds.length || bucket.approvals.length,
          estimatedApprovalsSaved: bucket.approvals.length,
          estimatedRetriesAddressed: 0,
          recommendation: "promote",
        },
      });
      if (candidate) {
        created.push(candidate);
        this.onCandidate?.(candidate);
      }
    }

    // 2. Skill distillation: recurring retry loops or successful multi-file workflows -> SKILL.md draft
    const retryEpisodes = episodes.filter((ep) => ep.frictionTags.includes("tool_retry_loop"));
    if (retryEpisodes.length >= threshold) {
      const projectSlug = slugify(cwd ? basename(cwd) : "workspace", "workspace");
      const targetPath = join(this.skillsRoot, `evolved-${projectSlug}-retry-guard`, "SKILL.md");
      if (!this.hasExistingCandidateForTarget(targetPath)) {
        const totalRetries = retryEpisodes.reduce((sum, ep) => sum + ep.retryCount, 0);
        const summaries = retryEpisodes
          .slice(0, 5)
          .map((ep) => `- \`${ep.episodeId}\` (${ep.retryCount} retries): ${ep.intentSummary}`)
          .join("\n");
        const skillContent = [
          "---",
          `name: evolved-${projectSlug}-retry-guard`,
          `description: Pre-flight verification checklist distilled from ${retryEpisodes.length} observed retry episodes.`,
          "---",
          "",
          `# ${projectSlug} Pre-Flight Guardrail`,
          "",
          "## Observed Evidence",
          summaries,
          "",
          "## Procedure",
          "1. Inspect the target file/command signature before invoking destructive or stateful tools.",
          "2. Run the narrowest verification command first instead of repeating broad commands.",
          "3. If a command fails twice with the same root cause, inspect environment state before retrying.",
          "",
        ].join("\n");
        const candidate = this.store.createEvolutionCandidate({
          kind: "skill",
          sourceEpisodeIds: retryEpisodes.map((ep) => ep.episodeId),
          targetPath,
          diffOrContent: skillContent,
          evalScore: {
            evaluatedEpisodes: episodes.length,
            matchedEpisodes: retryEpisodes.length,
            estimatedApprovalsSaved: 0,
            estimatedRetriesAddressed: totalRetries,
            recommendation: "promote",
          },
        });
        if (candidate) {
          created.push(candidate);
          this.onCandidate?.(candidate);
        }
      }
    }

    // 3. Memory distillation: recurring compaction pressure -> durable context hygiene note
    const compactEpisodes = episodes.filter((ep) => ep.compacted);
    if (compactEpisodes.length >= threshold) {
      const projectSlug = slugify(cwd ? basename(cwd) : "workspace", "workspace");
      const targetPath = join(this.memoryNotesRoot, `${projectSlug}-context-hygiene.md`);
      if (!this.hasExistingCandidateForTarget(targetPath)) {
        const note = [
          `# Context Hygiene Note (${projectSlug})`,
          "",
          `Observed context compaction in ${compactEpisodes.length} of ${episodes.length} recent episodes.`,
          "",
          "## Actionable Guidance",
          "- Prefer targeted `rg` searches and bounded slices over dumping large files into context.",
          "- Split independent subtasks cleanly to avoid repeated compaction cycles.",
          "",
          "## Source Episodes",
          ...compactEpisodes.slice(0, 10).map((ep) => `- ${ep.episodeId}: ${ep.intentSummary}`),
          "",
        ].join("\n");
        const candidate = this.store.createEvolutionCandidate({
          kind: "memory",
          sourceEpisodeIds: compactEpisodes.map((ep) => ep.episodeId),
          targetPath,
          diffOrContent: note,
          evalScore: {
            evaluatedEpisodes: episodes.length,
            matchedEpisodes: compactEpisodes.length,
            estimatedApprovalsSaved: 0,
            estimatedRetriesAddressed: 0,
            compactionsObserved: compactEpisodes.length,
            recommendation: "review",
          },
        });
        if (candidate) {
          created.push(candidate);
          this.onCandidate?.(candidate);
        }
      }
    }

    return { created, scannedEpisodes: episodes.length };
  }

  evaluateCandidate(candidateId) {
    const candidate = this.store.getEvolutionCandidate(candidateId);
    if (!candidate) {
      throw new Error(`Candidate not found: ${candidateId}`);
    }
    const episodes = this.store.searchEpisodes({ limit: 200 });
    const approvals = this.store.listRecentApprovals({ limit: 500 });

    const baselineTotalApprovals = approvals.length;
    const baselineTotalRetries = episodes.reduce((sum, ep) => sum + (Number(ep.retryCount) || 0), 0);
    const baselineCompactions = episodes.filter((ep) => ep.compacted).length;
    const baselineFrictionScore =
      baselineTotalApprovals + baselineTotalRetries * 2 + baselineCompactions * 3;

    let matchedEpisodes = 0;
    let estimatedApprovalsSaved = 0;
    let estimatedRetriesAddressed = 0;
    let estimatedCompactionsAddressed = 0;
    const riskFlags = [];

    if (candidate.kind === "policy") {
      const rule = JSON.parse(candidate.diffOrContent);
      const rawRegex = typeof rule.commandRegex === "string" ? rule.commandRegex.trim() : "";
      if (
        rule.action === "allow" &&
        (!rawRegex || rawRegex === ".*" || rawRegex === "^.*$" || rawRegex === ".+")
      ) {
        riskFlags.push("overly_broad_allow_rule");
      }
      const regex = rawRegex ? new RegExp(rawRegex, "i") : null;
      const matchedRuns = new Set();
      for (const ap of approvals) {
        if (rule.method && rule.method !== "*" && ap.method !== rule.method) continue;
        const cmd = extractCommandText(ap.params);
        if (regex && !regex.test(cmd)) continue;
        estimatedApprovalsSaved += 1;
        if (ap.runId) matchedRuns.add(ap.runId);
      }
      matchedEpisodes = episodes.filter((ep) => matchedRuns.has(ep.runId)).length;
    } else if (candidate.kind === "skill") {
      const retryEps = episodes.filter((ep) => ep.retryCount > 0 || ep.frictionTags.includes("tool_retry_loop"));
      matchedEpisodes = retryEps.length;
      estimatedRetriesAddressed = retryEps.reduce((sum, ep) => sum + ep.retryCount, 0);
      if (!candidate.diffOrContent || !candidate.diffOrContent.trim()) {
        riskFlags.push("empty_skill_content");
      }
    } else {
      const compactEps = episodes.filter((ep) => ep.compacted);
      matchedEpisodes = compactEps.length;
      estimatedCompactionsAddressed = compactEps.length;
      if (!candidate.diffOrContent || !candidate.diffOrContent.trim()) {
        riskFlags.push("empty_memory_content");
      }
    }

    const projectedApprovals = Math.max(0, baselineTotalApprovals - estimatedApprovalsSaved);
    const projectedRetries = Math.max(0, baselineTotalRetries - estimatedRetriesAddressed);
    const projectedCompactions = Math.max(0, baselineCompactions - estimatedCompactionsAddressed);
    const projectedFrictionScore =
      projectedApprovals + projectedRetries * 2 + projectedCompactions * 3;
    const frictionReductionPct =
      baselineFrictionScore > 0
        ? Math.round(((baselineFrictionScore - projectedFrictionScore) / baselineFrictionScore) * 100)
        : 0;

    const recommendation =
      riskFlags.length > 0
        ? "review"
        : estimatedApprovalsSaved >= 2 || estimatedRetriesAddressed >= 2 || matchedEpisodes >= 2
          ? "promote"
          : matchedEpisodes >= 1
            ? "review"
            : "insufficient_evidence";

    const evalScore = {
      evaluatedEpisodes: episodes.length,
      matchedEpisodes,
      estimatedApprovalsSaved,
      estimatedRetriesAddressed,
      recommendation,
      abComparison: {
        baseline: {
          totalApprovals: baselineTotalApprovals,
          totalRetries: baselineTotalRetries,
          compactionEpisodes: baselineCompactions,
          frictionScore: baselineFrictionScore,
        },
        treatment: {
          projectedApprovals,
          projectedRetries,
          projectedCompactions,
          projectedFrictionScore,
        },
        delta: {
          approvalsDelta: projectedApprovals - baselineTotalApprovals,
          retriesDelta: projectedRetries - baselineTotalRetries,
          compactionsDelta: projectedCompactions - baselineCompactions,
          frictionReductionPct,
          riskFlags,
        },
      },
      evaluatedAt: Date.now(),
    };

    const nextStatus = candidate.status === "draft" ? "verified" : candidate.status;
    return this.store.updateEvolutionCandidate(candidateId, {
      status: nextStatus,
      evalScore,
    });
  }

  applyCandidate(candidateId) {
    const candidate = this.store.getEvolutionCandidate(candidateId);
    if (!candidate) {
      throw new Error(`Candidate not found: ${candidateId}`);
    }
    if (candidate.status === "rejected") {
      throw new Error("Cannot apply a rejected candidate");
    }

    if (candidate.kind === "policy") {
      const rule = JSON.parse(candidate.diffOrContent);
      if (!rule.name || !rule.action) {
        throw new Error("Invalid policy rule JSON: requires name and action");
      }
      const appliedRule = this.store.upsertPolicyRule(rule);
      const updated = this.store.updateEvolutionCandidate(candidateId, { status: "applied" });
      return { candidate: updated, appliedRule };
    }

    if (candidate.kind === "skill") {
      const resolvedTarget = resolve(
        candidate.targetPath.startsWith("~/")
          ? join(homedir(), candidate.targetPath.slice(2))
          : candidate.targetPath,
      );
      if (!isPathInsideRoot(resolvedTarget, this.skillsRoot)) {
        throw new Error(
          `Blocked unsafe skill target path '${candidate.targetPath}': must reside under ${this.skillsRoot}`,
        );
      }
      mkdirSync(dirname(resolvedTarget), { recursive: true });
      writeFileSync(resolvedTarget, candidate.diffOrContent, "utf8");
      const updated = this.store.updateEvolutionCandidate(candidateId, { status: "applied" });
      return { candidate: updated, writtenPath: resolvedTarget };
    }

    if (candidate.kind === "memory") {
      const resolvedTarget = resolve(
        candidate.targetPath.startsWith("~/")
          ? join(homedir(), candidate.targetPath.slice(2))
          : candidate.targetPath,
      );
      if (!isPathInsideRoot(resolvedTarget, this.memoryNotesRoot)) {
        throw new Error(
          `Blocked unsafe memory target path '${candidate.targetPath}': must reside under ${this.memoryNotesRoot}`,
        );
      }
      mkdirSync(dirname(resolvedTarget), { recursive: true });
      writeFileSync(resolvedTarget, candidate.diffOrContent, "utf8");
      const updated = this.store.updateEvolutionCandidate(candidateId, { status: "applied" });
      return { candidate: updated, writtenPath: resolvedTarget };
    }

    throw new Error(`Unsupported candidate kind: ${candidate.kind}`);
  }

  rejectCandidate(candidateId) {
    const candidate = this.store.getEvolutionCandidate(candidateId);
    if (!candidate) {
      throw new Error(`Candidate not found: ${candidateId}`);
    }
    return this.store.updateEvolutionCandidate(candidateId, { status: "rejected" });
  }
}
