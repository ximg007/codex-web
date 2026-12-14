import {
  memo,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  isValidElement,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy, ImageOff, Maximize2, Table2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useThrottleMarkdownRender } from "@/hooks/useThrottleMarkdownRender";
import {
  isSafeImageUrl,
  isSafeLinkUrl,
  splitMarkdownBlocks,
} from "@/lib/structured-output";
import { copySanitizedText } from "@/lib/text-encoding";

const REMARK_PLUGINS = [remarkGfm];

const SANITIZE_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [
      ...(defaultSchema.attributes?.code || []),
      ["className", /^language-[\w-]+$/],
    ],
    input: [
      ...(defaultSchema.attributes?.input || []),
      ["type", "checkbox"],
      "checked",
      "disabled",
    ],
    img: ["src", "alt", "title", "width", "height"],
    th: [...(defaultSchema.attributes?.th || []), "align"],
    td: [...(defaultSchema.attributes?.td || []), "align"],
  },
};

const REHYPE_PLUGINS = [
  [rehypeSanitize, SANITIZE_SCHEMA] as const,
  [rehypeHighlight, { detect: false, ignoreMissing: true }] as const,
];

export function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child) => extractNodeText(child)).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

function formatCsvCell(value: string): string {
  const clean = value.replace(/\r?\n/g, " ").trim();
  if (/[",]/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

function extractTableMatrix(tableEl: HTMLTableElement | null): string[][] {
  if (!tableEl) return [];
  const rows = Array.from(tableEl.querySelectorAll("tr"));
  return rows
    .map((row) =>
      Array.from(row.querySelectorAll("th,td")).map((cell) =>
        (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
      ),
    )
    .filter((row) => row.length > 0);
}

// ── Code block with copy button ──────────────────────────────────────

function CodeBlock({ className, children }: { className?: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const langMatch = className?.match(/language-([\w-]+)/);
  const lang = langMatch?.[1] || "text";

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = useCallback(() => {
    const text = extractNodeText(children).replace(/\n$/, "");
    void copySanitizedText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2000);
    });
  }, [children]);

  return (
    <div className="group relative my-2">
      <div className="flex items-center justify-between rounded-t-md border border-border-subtle border-b-0 bg-bg-elevated px-3 py-1.5">
        <span className="text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
          {lang}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-[10px] text-text-tertiary opacity-0 transition-opacity hover:text-text-primary group-hover:opacity-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-success" />
              <span className="text-success">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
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

// ── Enhanced Table with CSV / Markdown copy ──────────────────────────

function EnhancedTable({ children }: { children?: ReactNode }) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copiedMode, setCopiedMode] = useState<"csv" | "md" | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const copyTable = useCallback((mode: "csv" | "md") => {
    const matrix = extractTableMatrix(tableRef.current);
    if (matrix.length === 0) return;
    const payload =
      mode === "csv"
        ? matrix.map((row) => row.map(formatCsvCell).join(",")).join("\n")
        : [
            `| ${matrix[0].join(" | ")} |`,
            `| ${matrix[0].map(() => "---").join(" | ")} |`,
            ...matrix.slice(1).map((row) => `| ${row.join(" | ")} |`),
          ].join("\n");

    void copySanitizedText(payload).then((ok) => {
      if (!ok) return;
      setCopiedMode(mode);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setCopiedMode(null);
      }, 1800);
    });
  }, []);

  return (
    <div className="my-2.5 overflow-hidden rounded-lg border border-border-subtle bg-bg-surface/60">
      <div className="flex items-center justify-between border-b border-border-subtle bg-bg-elevated/80 px-2.5 py-1 text-[10px] text-text-tertiary">
        <span className="inline-flex items-center gap-1 font-medium">
          <Table2 className="h-3 w-3 text-accent/80" />
          <span>数据表</span>
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => copyTable("csv")}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-bg-surface hover:text-text-primary"
            title="复制表格为 CSV"
          >
            {copiedMode === "csv" ? (
              <>
                <Check className="h-3 w-3 text-success" />
                <span className="text-success">已复制 CSV</span>
              </>
            ) : (
              <span>复制 CSV</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => copyTable("md")}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-bg-surface hover:text-text-primary"
            title="复制表格为 Markdown"
          >
            {copiedMode === "md" ? (
              <>
                <Check className="h-3 w-3 text-success" />
                <span className="text-success">已复制 MD</span>
              </>
            ) : (
              <span>复制 MD</span>
            )}
          </button>
        </div>
      </div>
      <div className="max-h-96 overflow-auto">
        <table ref={tableRef} className="w-full border-collapse text-xs">
          {children}
        </table>
      </div>
    </div>
  );
}

// ── Zoomable Image with Lightbox & Safe URL Guard ────────────────────

function ZoomableImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
  }, [src]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightboxOpen(false);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [lightboxOpen]);

  if (!isSafeImageUrl(src)) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-text-tertiary">
        <ImageOff className="h-3.5 w-3.5" />
        <span>{alt || "已拦截不安全图片链接"}</span>
      </span>
    );
  }

  if (loadFailed) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-text-tertiary">
        <ImageOff className="h-3.5 w-3.5" />
        <span>图片加载失败{alt ? `：${alt}` : ""}</span>
      </span>
    );
  }

  return (
    <>
      <span className="my-2 block">
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          className="group relative inline-block max-w-full overflow-hidden rounded-lg border border-border-subtle bg-bg-base text-left transition-colors hover:border-accent/50"
          title={title || "点击查看大图"}
        >
          <img
            src={src}
            alt={alt || ""}
            loading="lazy"
            onError={() => setLoadFailed(true)}
            className="max-h-80 max-w-full object-contain"
          />
          <span className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded bg-bg-base/80 px-1.5 py-0.5 text-[10px] text-text-primary opacity-0 transition-opacity group-hover:opacity-100">
            <Maximize2 className="h-3 w-3" />
            <span>放大</span>
          </span>
        </button>
        {alt && (
          <span className="mt-1 block text-[11px] text-text-tertiary">{alt}</span>
        )}
      </span>
      {lightboxOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={alt || "图片预览"}
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-xs"
        >
          <button
            type="button"
            onClick={() => setLightboxOpen(false)}
            aria-label="关闭图片预览"
            className="absolute right-5 top-5 rounded-full border border-white/20 bg-black/60 p-2 text-white hover:bg-black/80"
          >
            <X className="h-4 w-4" />
          </button>
          <img
            src={src}
            alt={alt || ""}
            onClick={(event) => event.stopPropagation()}
            className="max-h-[88vh] max-w-[92vw] rounded-lg border border-white/15 object-contain shadow-2xl"
          />
        </div>
      )}
    </>
  );
}

// ── Markdown renderer ─────────────────────────────────────────────────

const markdownComponents = {
  code(props: React.ComponentPropsWithoutRef<"code">) {
    const { className, children } = props;
    const isBlockCode =
      Boolean(className && /(?:language-|hljs)/.test(className)) ||
      extractNodeText(children).includes("\n");
    if (!isBlockCode) {
      return (
        <code className="rounded bg-bg-elevated px-1.5 py-0.5 text-xs font-mono text-accent">
          {children}
        </code>
      );
    }
    return <CodeBlock className={className}>{children}</CodeBlock>;
  },
  pre({ children }: React.ComponentPropsWithoutRef<"pre">) {
    return <>{children}</>;
  },
  a({ href, children }: React.ComponentPropsWithoutRef<"a">) {
    if (!isSafeLinkUrl(href)) {
      return <span className="text-text-secondary">{children}</span>;
    }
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
  img({ src, alt, title }: React.ComponentPropsWithoutRef<"img">) {
    return <ZoomableImage src={src} alt={alt} title={title} />;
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
      <blockquote className="my-2 border-l-2 border-accent/55 bg-bg-surface/45 py-1 pl-3 pr-2 rounded-r text-text-secondary">
        {children}
      </blockquote>
    );
  },
  table({ children }: React.ComponentPropsWithoutRef<"table">) {
    return <EnhancedTable>{children}</EnhancedTable>;
  },
  th({ children }: React.ComponentPropsWithoutRef<"th">) {
    return (
      <th className="sticky top-0 border-b border-r border-border-subtle bg-bg-elevated px-2.5 py-1.5 text-left font-medium text-text-primary last:border-r-0">
        {children}
      </th>
    );
  },
  td({ children }: React.ComponentPropsWithoutRef<"td">) {
    return (
      <td className="border-b border-r border-border-subtle px-2.5 py-1.5 text-text-secondary last:border-r-0">
        {children}
      </td>
    );
  },
  h1({ children }: React.ComponentPropsWithoutRef<"h1">) {
    return <h1 className="font-oriental-serif mb-2 mt-3 border-b border-border-subtle pb-1 text-base font-semibold text-text-primary">{children}</h1>;
  },
  h2({ children }: React.ComponentPropsWithoutRef<"h2">) {
    return <h2 className="font-oriental-serif mb-2 mt-3 text-sm font-semibold text-text-primary">{children}</h2>;
  },
  h3({ children }: React.ComponentPropsWithoutRef<"h3">) {
    return <h3 className="font-oriental-serif mb-1 mt-2 text-sm font-semibold text-text-primary">{children}</h3>;
  },
  p({ children }: React.ComponentPropsWithoutRef<"p">) {
    return <p className="my-1 leading-relaxed">{children}</p>;
  },
  hr() {
    return <hr className="my-3 border-border-subtle" />;
  },
};

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({
  block,
}: {
  block: string;
}) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS as never}
      components={markdownComponents}
    >
      {block}
    </ReactMarkdown>
  );
});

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
  const blocks = useMemo(() => splitMarkdownBlocks(renderedContent), [renderedContent]);

  return (
    <div className={cn("text-sm text-text-primary", className)}>
      {blocks.length <= 1 ? (
        <MemoizedMarkdownBlock block={renderedContent} />
      ) : (
        blocks.map((block, idx) => (
          <MemoizedMarkdownBlock
            key={idx < blocks.length - 1 ? `${idx}:${block.slice(0, 32)}` : `tail:${idx}`}
            block={block}
          />
        ))
      )}
    </div>
  );
});
