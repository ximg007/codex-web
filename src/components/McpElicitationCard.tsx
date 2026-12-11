import { useMemo, useState, type FormEvent } from "react";
import { ExternalLink, Plug } from "lucide-react";
import type {
  McpServerElicitationRequestParams,
  McpServerElicitationRequestResponse,
  PendingServerRequest,
} from "@/lib/types";

interface EnumChoice {
  value: string;
  label: string;
}

interface NormalizedField {
  key: string;
  title: string;
  description?: string;
  required: boolean;
  kind: "string" | "number" | "integer" | "boolean" | "select" | "multiselect";
  format?: string;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  choices?: EnumChoice[];
  defaultValue: unknown;
}

function extractEnumChoices(schema: Record<string, unknown>): EnumChoice[] | null {
  if (Array.isArray(schema.oneOf)) {
    const list = schema.oneOf
      .filter((item): item is { const: string; title?: string } =>
        Boolean(item && typeof item === "object" && "const" in item),
      )
      .map((item) => ({
        value: String(item.const),
        label: item.title ? String(item.title) : String(item.const),
      }));
    if (list.length > 0) return list;
  }
  if (Array.isArray(schema.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    return schema.enum.map((val, idx) => ({
      value: String(val),
      label: names[idx] ? String(names[idx]) : String(val),
    }));
  }
  return null;
}

function extractMultiChoices(schema: Record<string, unknown>): EnumChoice[] | null {
  const items = schema.items as Record<string, unknown> | undefined;
  if (!items || typeof items !== "object") return null;
  if (Array.isArray(items.anyOf)) {
    const list = items.anyOf
      .filter((item): item is { const: string; title?: string } =>
        Boolean(item && typeof item === "object" && "const" in item),
      )
      .map((item) => ({
        value: String(item.const),
        label: item.title ? String(item.title) : String(item.const),
      }));
    if (list.length > 0) return list;
  }
  if (Array.isArray(items.enum)) {
    return items.enum.map((val) => ({ value: String(val), label: String(val) }));
  }
  return null;
}

export function normalizeElicitationFields(requestedSchema: unknown): NormalizedField[] {
  if (!requestedSchema || typeof requestedSchema !== "object") return [];
  const record = requestedSchema as Record<string, unknown>;
  const properties = (record.properties ?? {}) as Record<string, Record<string, unknown>>;
  const requiredSet = new Set(
    Array.isArray(record.required) ? record.required.map((k) => String(k)) : [],
  );

  const fields: NormalizedField[] = [];
  for (const [key, rawSchema] of Object.entries(properties)) {
    if (!rawSchema || typeof rawSchema !== "object") continue;
    const type = String(rawSchema.type ?? "string");
    const title = typeof rawSchema.title === "string" && rawSchema.title ? rawSchema.title : key;
    const description =
      typeof rawSchema.description === "string" ? rawSchema.description : undefined;
    const required = requiredSet.has(key);

    if (type === "boolean") {
      fields.push({
        key,
        title,
        description,
        required,
        kind: "boolean",
        defaultValue: typeof rawSchema.default === "boolean" ? rawSchema.default : false,
      });
      continue;
    }

    if (type === "number" || type === "integer") {
      fields.push({
        key,
        title,
        description,
        required,
        kind: type,
        min: typeof rawSchema.minimum === "number" ? rawSchema.minimum : undefined,
        max: typeof rawSchema.maximum === "number" ? rawSchema.maximum : undefined,
        defaultValue: typeof rawSchema.default === "number" ? String(rawSchema.default) : "",
      });
      continue;
    }

    if (type === "array") {
      const choices = extractMultiChoices(rawSchema) ?? [];
      fields.push({
        key,
        title,
        description,
        required,
        kind: "multiselect",
        choices,
        defaultValue: Array.isArray(rawSchema.default)
          ? rawSchema.default.map((v) => String(v))
          : [],
      });
      continue;
    }

    const singleChoices = extractEnumChoices(rawSchema);
    if (singleChoices && singleChoices.length > 0) {
      fields.push({
        key,
        title,
        description,
        required,
        kind: "select",
        choices: singleChoices,
        defaultValue:
          typeof rawSchema.default === "string"
            ? rawSchema.default
            : required
              ? singleChoices[0].value
              : "",
      });
      continue;
    }

    fields.push({
      key,
      title,
      description,
      required,
      kind: "string",
      format: typeof rawSchema.format === "string" ? rawSchema.format : undefined,
      minLength: typeof rawSchema.minLength === "number" ? rawSchema.minLength : undefined,
      maxLength: typeof rawSchema.maxLength === "number" ? rawSchema.maxLength : undefined,
      defaultValue: typeof rawSchema.default === "string" ? rawSchema.default : "",
    });
  }
  return fields;
}

function mapStringInputType(format?: string): string {
  switch (format) {
    case "email":
      return "email";
    case "uri":
      return "url";
    case "date":
      return "date";
    case "date-time":
      return "datetime-local";
    default:
      return "text";
  }
}

export function McpElicitationCard({
  request,
  onRespond,
}: {
  request: PendingServerRequest;
  onRespond: (req: PendingServerRequest, result: McpServerElicitationRequestResponse) => void;
}) {
  const params = (request.params ?? {}) as Partial<McpServerElicitationRequestParams>;
  const serverName = params.serverName || "MCP server";
  const message = params.message || "Additional input requested";
  const mode = params.mode;

  const fields = useMemo(
    () =>
      mode && mode !== "url" && "requestedSchema" in params
        ? normalizeElicitationFields(params.requestedSchema)
        : [],
    [mode, params],
  );

  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const initial: Record<string, unknown> = {};
    for (const field of fields) {
      initial[field.key] = field.defaultValue;
    }
    return initial;
  });
  const [validationError, setValidationError] = useState<string | null>(null);

  const sendAction = (action: "decline" | "cancel") => {
    onRespond(request, { action, content: null, _meta: null });
  };

  if (mode === "url") {
    const url = "url" in params && typeof params.url === "string" ? params.url : "";
    const safeHref = /^https?:\/\//i.test(url) ? url : "";

    return (
      <div className="fade-in my-2 rounded-lg border border-info/30 bg-info/5 p-3.5 space-y-3">
        <div className="flex items-center gap-2">
          <Plug className="h-4 w-4 text-info" />
          <span className="text-sm font-medium text-text-primary">
            MCP request · {serverName}
          </span>
        </div>
        <p className="text-xs text-text-secondary">{message}</p>
        {safeHref && (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-border-default bg-bg-surface px-2.5 py-1.5 font-mono text-xs text-accent hover:bg-bg-elevated"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate max-w-md">{safeHref}</span>
          </a>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onRespond(request, { action: "accept", content: {}, _meta: null })}
            className="rounded-md bg-success/20 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/30"
          >
            Continue
          </button>
          <button
            type="button"
            onClick={() => sendAction("decline")}
            className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={() => sendAction("cancel")}
            className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const content: Record<string, string | number | boolean | string[]> = {};

    for (const field of fields) {
      const raw = values[field.key] ?? field.defaultValue;
      if (field.kind === "boolean") {
        content[field.key] = Boolean(raw);
        continue;
      }
      if (field.kind === "multiselect") {
        const arr = Array.isArray(raw) ? raw.map((item) => String(item)) : [];
        if (field.required && arr.length === 0) {
          setValidationError(`Please select at least one option for "${field.title}".`);
          return;
        }
        content[field.key] = arr;
        continue;
      }
      if (field.kind === "number" || field.kind === "integer") {
        const str = String(raw ?? "").trim();
        if (!str) {
          if (field.required) {
            setValidationError(`"${field.title}" is required.`);
            return;
          }
          continue;
        }
        const num = field.kind === "integer" ? Number.parseInt(str, 10) : Number(str);
        if (!Number.isFinite(num)) {
          setValidationError(`"${field.title}" must be a valid number.`);
          return;
        }
        content[field.key] = num;
        continue;
      }
      const textVal = String(raw ?? "");
      if (field.required && !textVal.trim()) {
        setValidationError(`"${field.title}" is required.`);
        return;
      }
      if (textVal !== "") {
        content[field.key] = textVal;
      }
    }

    setValidationError(null);
    onRespond(request, { action: "accept", content, _meta: null });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="fade-in my-2 rounded-lg border border-info/30 bg-info/5 p-3.5 space-y-3"
    >
      <div className="flex items-center gap-2">
        <Plug className="h-4 w-4 text-info" />
        <span className="text-sm font-medium text-text-primary">
          MCP input · {serverName}
        </span>
      </div>
      <p className="text-xs text-text-secondary">{message}</p>

      <div className="space-y-2.5">
        {fields.map((field) => {
          const currentVal = values[field.key] ?? field.defaultValue;
          const fieldId = `mcp-elicit-${String(request.requestId)}-${field.key}`;
          return (
            <div key={field.key} className="space-y-1">
              {field.kind !== "boolean" && (
                <label
                  htmlFor={fieldId}
                  className="block text-xs font-medium text-text-primary"
                >
                  {field.title}
                  {field.required && <span className="ml-1 text-danger">*</span>}
                </label>
              )}
              {field.description && field.kind !== "boolean" && (
                <p className="text-[11px] text-text-tertiary">{field.description}</p>
              )}

              {field.kind === "boolean" && (
                <label htmlFor={fieldId} className="flex items-center gap-2 text-xs text-text-primary cursor-pointer">
                  <input
                    id={fieldId}
                    type="checkbox"
                    checked={Boolean(currentVal)}
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [field.key]: e.target.checked }))
                    }
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span>{field.title}</span>
                  {field.description && (
                    <span className="text-[11px] text-text-tertiary">— {field.description}</span>
                  )}
                </label>
              )}

              {field.kind === "select" && field.choices && (
                <select
                  id={fieldId}
                  value={String(currentVal ?? "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary focus:border-accent/50 focus:outline-none"
                >
                  {!field.required && <option value="">— Select —</option>}
                  {field.choices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              )}

              {field.kind === "multiselect" && field.choices && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {field.choices.map((choice) => {
                    const selectedList = Array.isArray(currentVal) ? (currentVal as string[]) : [];
                    const checked = selectedList.includes(choice.value);
                    return (
                      <label
                        key={choice.value}
                        className="flex items-center gap-1.5 rounded border border-border-default bg-bg-surface px-2 py-1 text-xs text-text-secondary cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...selectedList, choice.value]
                              : selectedList.filter((item) => item !== choice.value);
                            setValues((prev) => ({ ...prev, [field.key]: next }));
                          }}
                          className="h-3 w-3 accent-accent"
                        />
                        <span>{choice.label}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {(field.kind === "number" || field.kind === "integer") && (
                <input
                  id={fieldId}
                  type="number"
                  step={field.kind === "integer" ? 1 : "any"}
                  min={field.min}
                  max={field.max}
                  value={String(currentVal ?? "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 font-mono text-xs text-text-primary focus:border-accent/50 focus:outline-none"
                />
              )}

              {field.kind === "string" && (
                <input
                  id={fieldId}
                  type={mapStringInputType(field.format)}
                  minLength={field.minLength}
                  maxLength={field.maxLength}
                  value={String(currentVal ?? "")}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  className="w-full rounded-md border border-border-default bg-bg-base px-2.5 py-1.5 text-xs text-text-primary focus:border-accent/50 focus:outline-none"
                />
              )}
            </div>
          );
        })}
      </div>

      {validationError && (
        <div className="text-xs text-danger">{validationError}</div>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={() => sendAction("cancel")}
          className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => sendAction("decline")}
          className="rounded-md bg-danger/20 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/30"
        >
          Decline
        </button>
        <button
          type="submit"
          className="rounded-md bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30"
        >
          Submit
        </button>
      </div>
    </form>
  );
}
