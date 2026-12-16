import { watch, existsSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { filesystemWatchTarget, normalizeTriggerWrite } from "./control-contracts.mjs";

export const DEFAULT_TRIGGER_BUDGET = {
  maxWallClockMs: 300_000,
  maxTotalTokens: 120_000,
  maxTurns: 10,
};

function parseCronField(field, min, max) {
  const values = new Set();
  for (const part of String(field).split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [rangePart, stepPart] = trimmed.split("/");
    const step = stepPart ? parseInt(stepPart, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) {
      throw new Error(`Invalid cron step in '${field}'`);
    }
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [lo, hi] = rangePart.split("-").map((v) => parseInt(v, 10));
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < min || hi > max || lo > hi) {
          throw new Error(`Invalid cron range in '${field}'`);
        }
        start = lo;
        end = hi;
      } else {
        const single = parseInt(rangePart, 10);
        if (!Number.isFinite(single) || single < min || single > max) {
          throw new Error(`Invalid cron value in '${field}'`);
        }
        start = single;
        end = stepPart ? max : single;
      }
    }
    for (let v = start; v <= end; v += step) {
      values.add(v);
    }
  }
  if (values.size === 0) throw new Error(`Empty cron field '${field}'`);
  return values;
}

/**
 * Computes the next matching epoch ms for a standard 5-field cron expression:
 * `minute hour dayOfMonth month dayOfWeek` (local timezone).
 */
export function computeNextCronTime(expression, fromMs = Date.now()) {
  const parts = String(expression || "")
    .trim()
    .split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`Cron expression must have 5 fields, got: '${expression}'`);
  }
  const minutes = parseCronField(parts[0], 0, 59);
  const hours = parseCronField(parts[1], 0, 23);
  const daysOfMonth = parseCronField(parts[2], 1, 31);
  const months = parseCronField(parts[3], 1, 12);
  const daysOfWeek = parseCronField(parts[4], 0, 6);

  // Start at the next whole minute strictly after fromMs
  const cursor = new Date(fromMs);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  // Search up to 366 days ahead (527,040 minutes max)
  for (let i = 0; i < 527_040; i += 1) {
    if (
      months.has(cursor.getMonth() + 1) &&
      daysOfMonth.has(cursor.getDate()) &&
      daysOfWeek.has(cursor.getDay()) &&
      hours.has(cursor.getHours()) &&
      minutes.has(cursor.getMinutes())
    ) {
      return cursor.getTime();
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

export function verifyWebhookSignature(secret, rawBody, signatureHeader) {
  if (!secret || typeof secret !== "string") return false;
  if (!signatureHeader || typeof signatureHeader !== "string") return false;
  const normalized = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : signatureHeader;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(normalized.trim().toLowerCase(), "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

const asPlainObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

function renderPromptTemplate(template, context) {
  return String(template || "")
    .replaceAll("{{timestamp}}", new Date(context.firedAt).toISOString())
    .replaceAll("{{triggerName}}", String(context.triggerName || ""))
    .replaceAll("{{event}}", JSON.stringify(context.event ?? {}));
}

/**
 * TriggerEngine: Executes budgeted autonomous runs triggered by Cron schedules,
 * local filesystem watchers, or HMAC-SHA256 signed webhooks — with 0 browsers open.
 */
export class TriggerEngine {
  constructor({
    engine,
    store,
    budgetGuard,
    onEvent = null,
    tickIntervalMs = 15_000,
    admitTurn = null,
    defaultModel = null,
    resolveModel = null,
    prepareFire = null,
  }) {
    this.engine = engine;
    this.store = store;
    this.budgetGuard = budgetGuard;
    this.onEvent = onEvent;
    this.admitTurn = typeof admitTurn === "function" ? admitTurn : null;
    this.defaultModel = typeof defaultModel === "string" && defaultModel.trim() ? defaultModel.trim() : null;
    // (model) => model to start with; lets the gateway swap in a stand-in while the catalog does not list it.
    this.resolveModel = typeof resolveModel === "function" ? resolveModel : null;
    // ({trigger, eventPayload, firedAt}) => null | {skip, reason, detail} | {threadStart, threadResume, turnStart, inputPrefix, meta}.
    // Extras are merged under the trigger's own cwd/sandbox/approvalPolicy/threadId/prompt, never over them.
    this.prepareFire = typeof prepareFire === "function" ? prepareFire : null;
    this.tickIntervalMs = tickIntervalMs;
    this.timer = null;
    this.fsWatchers = new Map();
    this.debounceTimers = new Map();
    this.inFlightTriggers = new Set();
  }

  start() {
    this.reconcileAll();
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.tick();
      }, this.tickIntervalMs);
      this.timer.unref?.();
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const watcher of this.fsWatchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.fsWatchers.clear();
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
  }

  reconcileAll() {
    const triggers = this.store.listTriggers({ enabledOnly: false });
    const activeFsIds = new Set();

    for (const trigger of triggers) {
      if (trigger.kind === "cron" && trigger.enabled && !trigger.nextRunAt && trigger.spec?.cron) {
        try {
          const nextRunAt = computeNextCronTime(trigger.spec.cron, Date.now());
          this.store.updateTrigger(trigger.triggerId, { nextRunAt });
        } catch {
          // invalid cron expression left unscheduled
        }
      }
      if (filesystemWatchTarget(trigger)) {
        activeFsIds.add(trigger.triggerId);
        this.ensureFsWatcher(trigger);
      }
    }

    for (const [id, watcher] of this.fsWatchers.entries()) {
      if (!activeFsIds.has(id)) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        this.fsWatchers.delete(id);
      }
    }
  }

  ensureFsWatcher(trigger) {
    if (this.fsWatchers.has(trigger.triggerId)) return;
    const target = filesystemWatchTarget(trigger);
    const targetPath = target?.path;
    if (!targetPath || !existsSync(targetPath)) return;
    try {
      const watcher = watch(targetPath, { recursive: Boolean(target.recursive) }, (eventType, filename) => {
        const fileStr = filename ? String(filename) : "";
        if (target.matchRegex) {
          try {
            if (!new RegExp(target.matchRegex).test(fileStr)) return;
          } catch {
            return;
          }
        }
        const debounceMs = Math.max(200, Number(target.debounceMs) || 2000);
        const existing = this.debounceTimers.get(trigger.triggerId);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(() => {
          this.debounceTimers.delete(trigger.triggerId);
          void this.fireTrigger(trigger.triggerId, { eventType, filename: fileStr, path: targetPath });
        }, debounceMs);
        timer.unref?.();
        this.debounceTimers.set(trigger.triggerId, timer);
      });
      this.fsWatchers.set(trigger.triggerId, watcher);
    } catch {
      // ignore unwatched path errors
    }
  }

  async tick(nowMs = Date.now()) {
    const enabled = this.store.listTriggers({ enabledOnly: true });
    const fired = [];
    for (const trigger of enabled) {
      if (trigger.kind !== "cron") continue;
      if (trigger.nextRunAt !== null && trigger.nextRunAt <= nowMs) {
        const nextRunAt = trigger.spec?.cron
          ? computeNextCronTime(trigger.spec.cron, nowMs)
          : null;
        this.store.updateTrigger(trigger.triggerId, { nextRunAt });
        const result = await this.fireTrigger(trigger.triggerId, { scheduledFor: trigger.nextRunAt });
        fired.push(result);
      }
    }
    return fired;
  }

  createTrigger(input) {
    const normalized = normalizeTriggerWrite(input || {});
    const budget = {
      ...DEFAULT_TRIGGER_BUDGET,
      ...(normalized.budget && typeof normalized.budget === "object" ? normalized.budget : {}),
    };
    let nextRunAt = normalized.nextRunAt ?? null;
    if (normalized.kind === "cron" && normalized.spec?.cron && nextRunAt === null) {
      nextRunAt = computeNextCronTime(normalized.spec.cron, Date.now());
    }
    const created = this.store.createTrigger({
      ...normalized,
      sandboxProfile: normalized.sandboxProfile || "read-only",
      budget,
      nextRunAt,
    });
    this.reconcileAll();
    return created;
  }

  async fireTrigger(triggerId, eventPayload = {}) {
    const trigger = this.store.getTrigger(triggerId);
    if (!trigger) {
      throw new Error(`Trigger not found: ${triggerId}`);
    }
    if (this.inFlightTriggers.has(triggerId)) {
      return { skipped: true, reason: "trigger_already_running", triggerId };
    }
    this.inFlightTriggers.add(triggerId);
    const firedAt = Date.now();
    try {
      let prepared = null;
      if (this.prepareFire) {
        try {
          prepared = (await this.prepareFire({ trigger, eventPayload, firedAt })) ?? null;
        } catch (err) {
          prepared = { skip: true, reason: "prepare_failed", detail: { message: String(err?.message ?? err) } };
        }
        if (prepared?.skip) {
          const reason = typeof prepared.reason === "string" && prepared.reason ? prepared.reason : "prepare_skipped";
          const detail = asPlainObject(prepared.detail);
          if (typeof this.onEvent === "function") {
            this.onEvent({
              threadId: null,
              runId: null,
              kind: "gateway/triggerSkipped",
              payload: { triggerId, triggerName: trigger.name, reason, detail },
            });
          }
          return { skipped: true, reason, triggerId, detail };
        }
      }
      const sandbox = trigger.sandboxProfile || "read-only";
      const threadStartExtra = asPlainObject(prepared?.threadStart);
      const threadResumeExtra = asPlainObject(prepared?.threadResume);
      const turnStartExtra = asPlainObject(prepared?.turnStart);
      const inputPrefix = Array.isArray(prepared?.inputPrefix) ? prepared.inputPrefix : [];
      const meta = prepared?.meta;

      let threadId = trigger.targetThreadId;
      let threadMethod = "thread/start";
      let threadResult = null;
      if (trigger.threadStrategy === "reuse_thread" && threadId) {
        // A bare resume of a cold thread falls back to the global default sandbox, so restate it every time.
        threadMethod = "thread/resume";
        threadResult = await this.engine.request("thread/resume", {
          ...threadResumeExtra,
          threadId,
          excludeTurns: true,
          sandbox,
          approvalPolicy: "on-request",
        });
      } else {
        const model = this.defaultModel ? (this.resolveModel?.(this.defaultModel) ?? this.defaultModel) : null;
        const started = await this.engine.request("thread/start", {
          ...threadStartExtra,
          ...(trigger.cwd ? { cwd: trigger.cwd } : {}),
          ...(model && !("model" in threadStartExtra) ? { model } : {}),
          sandbox,
          approvalPolicy: "on-request",
        });
        threadResult = started;
        threadId = started?.thread?.id || started?.threadId || started?.id;
        if (!threadId) {
          throw new Error("thread/start did not return a threadId");
        }
        if (trigger.threadStrategy === "reuse_thread") {
          this.store.updateTrigger(triggerId, { targetThreadId: threadId });
        }
      }

      // The hook sees the thread before its first turn: it can map it and refuse a sandbox it did not ask for.
      // A failed or throwing check skips the fire (fail-closed); the thread exists but gets no turn.
      if (typeof prepared?.onThread === "function") {
        let check;
        try {
          check = (await prepared.onThread({ threadId, method: threadMethod, result: threadResult })) ?? { ok: true };
        } catch (err) {
          check = { ok: false, reason: "thread_check_failed", detail: { message: String(err?.message ?? err) } };
        }
        if (check?.ok === false) {
          const reason = typeof check.reason === "string" && check.reason ? check.reason : "thread_check_failed";
          const detail = { ...asPlainObject(check.detail), threadId };
          if (typeof this.onEvent === "function") {
            this.onEvent({
              threadId,
              runId: null,
              kind: "gateway/triggerSkipped",
              payload: { triggerId, triggerName: trigger.name, reason, detail },
            });
          }
          return { skipped: true, reason, triggerId, threadId, detail };
        }
      }

      const budget = {
        ...DEFAULT_TRIGGER_BUDGET,
        ...(trigger.budget || {}),
      };
      const promptText = renderPromptTemplate(trigger.promptTemplate, {
        firedAt,
        triggerName: trigger.name,
        event: eventPayload,
      });
      if (typeof this.admitTurn !== "function") {
        throw new Error("TriggerEngine requires admitTurn");
      }
      const admitted = await this.admitTurn({
        threadId,
        triggerId,
        model: null,
        cwd: trigger.cwd,
        budget,
        captureCheckpoint: false,
        ifActive: "create",
        turnParams: {
          ...turnStartExtra,
          threadId,
          input: [...inputPrefix, { type: "text", text: promptText }],
        },
      });
      const run = admitted.run;
      const turnId = admitted.turnId ?? null;
      this.store.updateTrigger(triggerId, { lastRunAt: firedAt });

      if (typeof this.onEvent === "function") {
        this.onEvent({
          threadId,
          runId: run.runId,
          kind: "gateway/triggerFired",
          payload: {
            triggerId,
            triggerName: trigger.name,
            kind: trigger.kind,
            threadId,
            turnId,
            budget,
            ...(meta !== undefined ? { meta } : {}),
          },
        });
      }

      return { fired: true, triggerId, threadId, runId: run.runId, turnId, ...(meta !== undefined ? { meta } : {}) };
    } finally {
      this.inFlightTriggers.delete(triggerId);
    }
  }
}
