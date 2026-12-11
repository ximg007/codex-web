import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { McpElicitationCard } from "./McpElicitationCard";
import type { PendingServerRequest } from "@/lib/types";

describe("McpElicitationCard", () => {
  it("renders typed form fields, enforces required validation, and submits structured content", () => {
    const onRespond = vi.fn();
    const req: PendingServerRequest = {
      requestId: 99,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "t1",
        turnId: "turn-1",
        serverName: "github",
        environmentId: null,
        mode: "form",
        _meta: null,
        message: "Configure repository settings",
        requestedSchema: {
          type: "object",
          required: ["repo", "retries"],
          properties: {
            repo: { type: "string", title: "Repository" },
            retries: { type: "integer", title: "Retries", minimum: 1, maximum: 5, default: 2 },
            private: { type: "boolean", title: "Private repo", default: true },
            branch: {
              type: "string",
              title: "Default branch",
              oneOf: [
                { const: "main", title: "Main" },
                { const: "develop", title: "Develop" },
              ],
              default: "main",
            },
            scopes: {
              type: "array",
              title: "Scopes",
              items: { type: "string", enum: ["read", "write"] },
            },
          },
        },
      },
    };

    render(<McpElicitationCard request={req} onRespond={onRespond} />);

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByText(/"Repository" is required/i)).toBeTruthy();
    expect(onRespond).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Repository/i), { target: { value: "openai/codex" } });
    fireEvent.change(screen.getByLabelText(/Retries/i), { target: { value: "3" } });
    fireEvent.click(screen.getByLabelText("write"));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(onRespond).toHaveBeenCalledWith(req, {
      action: "accept",
      content: {
        repo: "openai/codex",
        retries: 3,
        private: true,
        branch: "main",
        scopes: ["write"],
      },
      _meta: null,
    });
  });

  it("supports url elicitation mode and decline action", () => {
    const onRespond = vi.fn();
    const req: PendingServerRequest = {
      requestId: 100,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "t1",
        turnId: null,
        serverName: "oauth-mcp",
        environmentId: null,
        mode: "url",
        _meta: null,
        message: "Authorize in browser",
        url: "https://example.com/oauth/authorize",
        elicitationId: "elicit-1",
      },
    };

    render(<McpElicitationCard request={req} onRespond={onRespond} />);
    const link = screen.getByRole("link", { name: /example\.com\/oauth\/authorize/i });
    expect(link.getAttribute("href")).toBe("https://example.com/oauth/authorize");

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onRespond).toHaveBeenCalledWith(req, {
      action: "decline",
      content: null,
      _meta: null,
    });
  });
});
