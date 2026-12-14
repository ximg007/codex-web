/**
 * Magpie `/v1/models` -> chat model catalog.
 *
 * Shared by `npm run models:sync` (the bundled snapshot) and the gateway's
 * runtime sync (配置 → Magpie 模型同步). Only chat models are kept: anything
 * whose output includes image, video or audio is dropped. Reasoning efforts
 * come from `supported_reasoning_levels` (falling back to `reasoning_levels`);
 * the Fast tier comes from `service_tiers` (`priority` / `fast`).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const NON_CHAT_OUTPUTS = new Set(["image", "video", "audio"]);
const FAST_TIER_IDS = new Set(["fast", "priority"]);
const GROUP_LABEL_OVERRIDES = {
  auto: "Magpie 路由组",
};

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.length > 0) : [];
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function isChatModel(model) {
  if (!model || typeof model.id !== "string" || !model.id) return false;
  return !strings(model.modalities?.output).some((kind) => NON_CHAT_OUTPUTS.has(kind));
}

export function modelEfforts(model) {
  const levels = Array.isArray(model?.supported_reasoning_levels)
    ? strings(model.supported_reasoning_levels.map((level) => level?.effort))
    : [];
  return [...new Set(levels.length > 0 ? levels : strings(model?.reasoning_levels))];
}

export function modelFastTier(model) {
  const tiers = Array.isArray(model?.service_tiers) ? model.service_tiers : [];
  const tier = tiers.find(
    (entry) =>
      entry &&
      typeof entry.id === "string" &&
      (FAST_TIER_IDS.has(entry.id) || text(entry.name).toLowerCase() === "fast"),
  );
  if (!tier) return null;
  return { id: tier.id, name: text(tier.name) || "Fast", description: text(tier.description) };
}

function groupOf(model) {
  const slash = model.id.indexOf("/");
  if (slash > 0) return model.id.slice(0, slash);
  return text(model.owned_by) || "magpie";
}

function groupLabel(group, model) {
  if (GROUP_LABEL_OVERRIDES[group]) return GROUP_LABEL_OVERRIDES[group];
  const label = text(model.magpie_label);
  const sep = label.lastIndexOf(" · ");
  return (sep >= 0 && label.slice(sep + 3).trim()) || group;
}

export function buildCatalog(body) {
  const data = Array.isArray(body?.data) ? body.data : null;
  if (!data) throw new Error("expected an OpenAI-style { data: [...] } model list");
  const models = [];
  const groups = new Map();
  const skipped = [];
  const seen = new Set();
  for (const raw of data) {
    if (!isChatModel(raw)) {
      if (typeof raw?.id === "string") skipped.push(raw.id);
      continue;
    }
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    const group = groupOf(raw);
    if (!groups.has(group)) groups.set(group, { id: group, label: groupLabel(group, raw) });
    const efforts = modelEfforts(raw);
    models.push({
      id: raw.id,
      label: text(raw.display_name) || raw.id,
      group,
      reasoning: raw.reasoning === true || efforts.length > 0,
      efforts,
      fastTier: modelFastTier(raw),
      contextWindow: typeof raw.context_window === "number" ? raw.context_window : null,
      inputModalities: strings(raw.modalities?.input),
    });
  }
  return { models, groups: [...groups.values()], skipped };
}

/** `http://<addr>` from Magpie's ~/.config/magpie/gateway.json, or "" when Magpie is not running. */
export function detectMagpieGatewayUrl(homeDir = homedir()) {
  try {
    const info = JSON.parse(readFileSync(join(homeDir, ".config", "magpie", "gateway.json"), "utf8"));
    return typeof info?.addr === "string" && info.addr ? `http://${info.addr}` : "";
  } catch {
    return "";
  }
}
