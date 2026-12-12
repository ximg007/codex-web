import { memo, useState, useCallback } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";
import { useThrottleMarkdownRender } from "@/hooks/useThrottleMarkdownRender";

const REMARK_PLUGINS = [remarkGfm];

const REHYPE_PLUGINS = [
  [rehypeHighlight, { detect: true, ignoreMissing: true }] as const,
];

// ── Code block with copy button ──────────────────────────────────────

function CodeBlock({ className, children }: { className?: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const lang = className?.replace("language-", "") || "text";

  const handleCopy = useCallback(() => {
    const text = typeof children === "string"
      ? children
      : Array.isArray(children)
        ? children.join("")
        : String(children ?? "");
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [children]);

  return (
    <div className="group relative my-2">
      <div className="flex items-center justify-between rounded-t-md border border-border-subtle border-b-0 bg-bg-elevated px-3 py-1.5">
        <span className="text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
          {lang}
        </span>
        <button
          onClick={handleCopy}
          className="flex items-center gap-1 text-[10px] text-text-tertiary opacity-0 transition-opacity hover:text-text-primary group-hover:opacity-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-success" />
              <span className="text-success">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-auto rounded-b-md border border-border-subtle bg-bg-base p-3 text-xs leading-relaxed">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

// ── Markdown renderer ─────────────────────────────────────────────────

const markdownComponents = {
  code(props: React.ComponentPropsWithoutRef<"code">) {
    const { className, children } = props;
    // Inline code (no newline) vs block code
    const isInline = !className && typeof children === "string" && !children.includes("\n");
    if (isInline) {
      return (
        <code className="rounded bg-bg-elevated px-1.5 py-0.5 text-xs font-mono text-accent">
          {children}
        </code>
      );
    }
    return <CodeBlock className={className}>{children}</CodeBlock>;
  },
  pre({ children }: React.ComponentPropsWithoutRef<"pre">) {
    // Unwrap <pre> because CodeBlock already renders its own <pre>
    return <>{children}</>;
  },
  a({ href, children }: React.ComponentPropsWithoutRef<"a">) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-accent hover:underline"
      >
        {children}
      </a>
    );
  },
  ul({ children }: React.ComponentPropsWithoutRef<"ul">) {
    return <ul className="my-1 ml-4 list-disc space-y-0.5">{children}</ul>;
  },
  ol({ children }: React.ComponentPropsWithoutRef<"ol">) {
    return <ol className="my-1 ml-4 list-decimal space-y-0.5">{children}</ol>;
  },
  li({ children }: React.ComponentPropsWithoutRef<"li">) {
    return <li className="text-sm">{children}</li>;
  },
  blockquote({ children }: React.ComponentPropsWithoutRef<"blockquote">) {
    return (
      <blockquote className="my-2 border-l-2 border-accent/30 pl-3 text-text-secondary italic">
        {children}
      </blockquote>
    );
  },
  table({ children }: React.ComponentPropsWithoutRef<"table">) {
    return (
      <div className="my-2 overflow-x-auto">
        <table className="w-full border-collapse text-xs">{children}</table>
      </div>
    );
  },
  th({ children }: React.ComponentPropsWithoutRef<"th">) {
    return (
      <th className="border border-border-subtle bg-bg-elevated px-2 py-1 text-left font-medium text-text-primary">
        {children}
      </th>
    );
  },
  td({ children }: React.ComponentPropsWithoutRef<"td">) {
    return (
      <td className="border border-border-subtle px-2 py-1 text-text-secondary">
        {children}
      </td>
    );
  },
  h1({ children }: React.ComponentPropsWithoutRef<"h1">) {
    return <h1 className="mb-2 mt-3 text-base font-semibold text-text-primary">{children}</h1>;
  },
  h2({ children }: React.ComponentPropsWithoutRef<"h2">) {
    return <h2 className="mb-2 mt-3 text-sm font-semibold text-text-primary">{children}</h2>;
  },
  h3({ children }: React.ComponentPropsWithoutRef<"h3">) {
    return <h3 className="mb-1 mt-2 text-sm font-medium text-text-primary">{children}</h3>;
  },
  p({ children }: React.ComponentPropsWithoutRef<"p">) {
    return <p className="my-1 leading-relaxed">{children}</p>;
  },
  hr() {
    return <hr className="my-3 border-border-subtle" />;
  },
};

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  className,
  streaming = false,
}: {
  content: string;
  className?: string;
  streaming?: boolean;
}) {
  const renderedContent = useThrottleMarkdownRender(content, streaming);

  return (
    <div className={cn("text-sm text-text-primary", className)}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS as never}
        components={markdownComponents}
      >
        {renderedContent}
      </ReactMarkdown>
    </div>
  );
});
