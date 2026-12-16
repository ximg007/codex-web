import { execFile } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const DEFAULT_CALLBACK_TTL_MS = 15 * 60 * 1000;

function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function sendMacOsAlert(title, body) {
  if (process.platform !== "darwin") return;
  const safeTitle = String(title).replace(/["\\]/g, " ");
  const safeBody = String(body).replace(/["\\]/g, " ");
  execFile("osascript", ["-e", `display notification "${safeBody}" with title "${safeTitle}"`], () => {});
}

/**
 * ChannelHub: Multi-surface notification & bidirectional remote approval router.
 * Supports macOS desktop alerts, signed generic webhooks, and lightweight Telegram/Feishu
 * HTTP hooks with zero external SDK dependencies.
 */
export class ChannelHub {
  constructor({ store, gateway, fetchImpl = globalThis.fetch, enableMacOsAlerts = false }) {
    this.store = store;
    this.gateway = gateway;
    this.fetchImpl = fetchImpl;
    this.enableMacOsAlerts = enableMacOsAlerts;
    /** @type {Map<string, { requestId: string, channelId: string, expiresAt: number }>} */
    this.approvalTokens = new Map();
  }

  mintApprovalToken(requestId, channelId, ttlMs = DEFAULT_CALLBACK_TTL_MS) {
    const token = randomBytes(24).toString("hex");
    this.approvalTokens.set(token, {
      requestId: String(requestId),
      channelId,
      expiresAt: Date.now() + ttlMs,
    });
    return token;
  }

  consumeApprovalToken(token, requestId) {
    if (!token || typeof token !== "string") return null;
    let matchedKey = null;
    let matchedEntry = null;
    for (const [key, entry] of this.approvalTokens.entries()) {
      if (safeEqualHex(key, token)) {
        matchedKey = key;
        matchedEntry = entry;
        break;
      }
    }
    if (!matchedKey || !matchedEntry) return null;
    // Single-use: burn token immediately even if expired or mismatched
    this.approvalTokens.delete(matchedKey);
    if (matchedEntry.expiresAt < Date.now()) return null;
    if (String(requestId) !== matchedEntry.requestId) return null;
    return matchedEntry;
  }

  async dispatchToChannel(channel, eventPayload) {
    if (!channel || !channel.enabled) return { delivered: false, reason: "disabled" };

    if (channel.kind === "macos") {
      if (this.enableMacOsAlerts) {
        sendMacOsAlert(eventPayload.title || "Codex Gateway", eventPayload.message || "");
      }
      return { delivered: true, kind: "macos" };
    }

    if (channel.kind === "webhook") {
      const url = channel.config?.url;
      if (!url) return { delivered: false, reason: "missing_url" };
      const rawBody = JSON.stringify(eventPayload);
      const headers = { "Content-Type": "application/json" };
      if (channel.config?.secret) {
        headers["X-Codex-Signature"] =
          "sha256=" + createHmac("sha256", channel.config.secret).update(rawBody).digest("hex");
      }
      const resp = await this.fetchImpl(url, { method: "POST", headers, body: rawBody });
      return { delivered: resp.ok, status: resp.status, kind: "webhook" };
    }

    if (channel.kind === "telegram") {
      const token = channel.config?.botToken;
      const chatId = channel.config?.chatId;
      if (!token || !chatId) return { delivered: false, reason: "missing_telegram_config" };
      const url = `https://api.telegram.org/bot${token}/sendMessage`;
      const text = `${eventPayload.title || "Codex Gateway"}\n${eventPayload.message || ""}`;
      const resp = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
      return { delivered: resp.ok, status: resp.status, kind: "telegram" };
    }

    if (channel.kind === "feishu") {
      const url = channel.config?.webhookUrl;
      if (!url) return { delivered: false, reason: "missing_feishu_url" };
      const resp = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          msg_type: "text",
          content: { text: `${eventPayload.title || "Codex Gateway"}\n${eventPayload.message || ""}` },
        }),
      });
      return { delivered: resp.ok, status: resp.status, kind: "feishu" };
    }

    return { delivered: false, reason: "unsupported_kind" };
  }

  async notifyApprovalRequired(approvalRecord) {
    const channels = this.store.listChannels({ enabledOnly: true });
    const results = [];
    for (const channel of channels) {
      const callbackToken = this.mintApprovalToken(approvalRecord.requestId, channel.channelId);
      const payload = {
        event: "approval_required",
        title: `Approval Required (${approvalRecord.method})`,
        message: `Thread ${approvalRecord.threadId || "unknown"} awaits approval for request ${approvalRecord.requestId}`,
        requestId: approvalRecord.rawRequestId,
        threadId: approvalRecord.threadId,
        method: approvalRecord.method,
        params: approvalRecord.params,
        callbackToken,
        callbackPath: "/api/gateway/channels/approval-callback",
      };
      try {
        const outcome = await this.dispatchToChannel(channel, payload);
        results.push({ channelId: channel.channelId, ...outcome });
      } catch (err) {
        results.push({
          channelId: channel.channelId,
          delivered: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  /** Fan a bot skip/verification notice ({ title, message, ... }) out to every enabled channel. */
  async notifyBotEvent(payload) {
    const channels = this.store.listChannels({ enabledOnly: true });
    const results = [];
    for (const channel of channels) {
      try {
        const outcome = await this.dispatchToChannel(channel, payload);
        results.push({ channelId: channel.channelId, ...outcome });
      } catch (err) {
        results.push({
          channelId: channel.channelId,
          delivered: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  async notifyRunCompleted(run, episode) {
    const channels = this.store.listChannels({ enabledOnly: true });
    const results = [];
    for (const channel of channels) {
      const payload = {
        event: "run_completed",
        title: `Autonomous Run Finished (${run.status})`,
        message: episode?.intentSummary || `Thread ${run.threadId} finished with status ${run.status}`,
        runId: run.runId,
        threadId: run.threadId,
        triggerId: run.triggerId,
        status: run.status,
        episodeId: episode?.episodeId ?? null,
      };
      try {
        const outcome = await this.dispatchToChannel(channel, payload);
        results.push({ channelId: channel.channelId, ...outcome });
      } catch (err) {
        results.push({
          channelId: channel.channelId,
          delivered: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  handleRemoteApprovalCallback({ requestId, decision, callbackToken, result, actor = "remote" }) {
    const tokenEntry = this.consumeApprovalToken(callbackToken, requestId);
    if (!tokenEntry) {
      return { authorized: false, statusCode: 401, error: "Invalid, expired, or already-used callbackToken" };
    }
    const payload = result !== undefined ? result : { decision: decision === "accept" ? "accept" : "decline" };
    const out = this.gateway.resolveApproval(
      requestId,
      { result: payload },
      `channel:${tokenEntry.channelId}:${actor}`,
    );
    return {
      authorized: true,
      statusCode: out.won ? 200 : 409,
      ...out,
    };
  }

  async routeInboundMessage({ channelId, sessionKey, text, cwd = null, idempotencyKey }) {
    if (!sessionKey || typeof sessionKey !== "string") {
      throw new Error("sessionKey is required");
    }
    if (!text || typeof text !== "string") {
      throw new Error("text is required");
    }
    const channel = this.store.getChannel(channelId);
    if (!channel || !channel.enabled) {
      throw new Error(`Channel not found or disabled: ${channelId}`);
    }

    let route = this.store.getChannelRoute(sessionKey);
    let createdThread = false;
    if (!route) {
      const model =
        typeof this.gateway.effectiveNewThreadModel === "function"
          ? this.gateway.effectiveNewThreadModel()
          : this.gateway.defaultNewThreadModel;
      const started = await this.gateway.engine.request("thread/start", {
        ...(cwd ? { cwd } : {}),
        ...(model ? { model } : {}),
        sandbox: "workspace-write",
        approvalPolicy: "on-request",
      });
      const threadId = started?.thread?.id || started?.threadId || started?.id;
      if (!threadId) throw new Error("Engine did not return a threadId for inbound channel route");
      route = this.store.upsertChannelRoute({ sessionKey, channelId, threadId });
      createdThread = true;
    }

    const queued = await this.gateway.enqueueSubmission({
      threadId: route.threadId,
      idempotencyKey: idempotencyKey || `in-${channelId}-${sessionKey}-${Date.now()}`,
      payload: { input: [{ type: "text", text }], displayText: text },
      mode: "queue",
    });

    return {
      sessionKey,
      threadId: route.threadId,
      createdThread,
      queued,
    };
  }
}
