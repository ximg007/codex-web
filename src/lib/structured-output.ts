export interface TurnFileChangeSummary {
  fileCount: number;
  added: number;
  removed: number;
  firstItemKey: string;
}

export interface SectionMediaBadges {
  tables: number;
  images: number;
  codeBlocks: number;
  taskItems: number;
}

export interface StructuredSection {
  id: string;
  index: number;
  title: string;
  body: string;
  badges: SectionMediaBadges;
}

export interface StructuredConclusion {
  mode: "directive" | "auto";
  title?: string;
  conclusionTitle: string;
  conclusion: string;
  sections: StructuredSection[];
  stats: {
    sectionCount: number;
    tableCount: number;
    imageCount: number;
    codeBlockCount: number;
    taskCount: number;
  };
}

const CONCLUSION_HEADING_RE =
  /^(?:[一二三四五六七八九十\d]+[、.．)\s]*)?(?:核心结论|总体结论|最终结论|结论与建议|结论|总结|核心摘要|摘要|概览|总览|tl;?dr|summary|conclusion|executive\s+summary|overview)(?:[：:].*)?$/i;

const SAFE_IMAGE_DATA_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;

export function isSafeImageUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (trimmed.startsWith("./") || trimmed.startsWith("../")) return true;
  if (SAFE_IMAGE_DATA_RE.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function isSafeLinkUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#") || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) return true;
  if (trimmed.startsWith("./") || trimmed.startsWith("../")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

function detectFenceMarker(line: string): { char: "`" | "~"; length: number } | null {
  const match = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
  if (!match) return null;
  const seq = match[1];
  return { char: seq[0] as "`" | "~", length: seq.length };
}

function isFenceClosing(line: string, open: { char: "`" | "~"; length: number }): boolean {
  const trimmed = line.trim();
  if (trimmed.length < open.length) return false;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== open.char) return false;
  }
  return true;
}

export function splitMarkdownBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let buffer: string[] = [];
  let activeFence: { char: "`" | "~"; length: number } | null = null;

  const flush = () => {
    const joined = buffer.join("\n").trim();
    if (joined) {
      blocks.push(joined);
    }
    buffer = [];
  };

  for (const line of lines) {
    if (activeFence) {
      buffer.push(line);
      if (isFenceClosing(line, activeFence)) {
        activeFence = null;
        flush();
      }
      continue;
    }

    const fence = detectFenceMarker(line);
    if (fence) {
      if (buffer.length > 0) {
        flush();
      }
      activeFence = fence;
      buffer.push(line);
      continue;
    }

    if (line.trim() === "") {
      if (buffer.length > 0) {
        flush();
      }
      continue;
    }

    if (/^#{1,6}\s+/.test(line) && buffer.length > 0) {
      flush();
      buffer.push(line);
      continue;
    }

    buffer.push(line);
  }

  flush();
  return blocks;
}

export function countMarkdownMedia(markdown: string): SectionMediaBadges {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let activeFence: { char: "`" | "~"; length: number } | null = null;
  let codeBlocks = 0;
  let tables = 0;
  let images = 0;
  let taskItems = 0;
  let inTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (activeFence) {
      if (isFenceClosing(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }
    const fence = detectFenceMarker(line);
    if (fence) {
      activeFence = fence;
      codeBlocks += 1;
      inTable = false;
      continue;
    }

    const nextLine = lines[i + 1] ?? "";
    const looksLikeTableHeader =
      line.includes("|") &&
      /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(nextLine);
    if (looksLikeTableHeader && !inTable) {
      tables += 1;
      inTable = true;
    } else if (inTable && !line.includes("|")) {
      inTable = false;
    }

    const imgMatches = line.match(/!\[[^\]]*\]\([^)]+\)/g);
    if (imgMatches) {
      images += imgMatches.length;
    }

    if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) {
      taskItems += 1;
    }
  }

  return { tables, images, codeBlocks, taskItems };
}

function slugifySectionId(title: string, index: number): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned ? `sec-${index + 1}-${cleaned}` : `sec-${index + 1}`;
}

function cleanHeadingTitle(raw: string): string {
  return raw
    .trim()
    .replace(/^\*\*|\*\*$/g, "")
    .replace(/^__+|__+$/g, "")
    .replace(/^\s*#+\s*/, "")
    .replace(/`/g, "")
    .replace(/[：:]\s*$/, "")
    .trim();
}

function parseDirectiveMode(markdown: string): StructuredConclusion | null {
  if (!/^:::(?:conclusion|section)\b/m.test(markdown)) {
    return null;
  }

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let activeFence: { char: "`" | "~"; length: number } | null = null;
  let currentKind: "conclusion" | "section" | null = null;
  let currentTitle = "";
  let buffer: string[] = [];
  let conclusion = "";
  let conclusionTitle = "核心结论";
  const rawSections: Array<{ title: string; body: string }> = [];

  const commit = () => {
    const body = buffer.join("\n").trim();
    if (!currentKind || !body) {
      buffer = [];
      currentKind = null;
      return;
    }
    if (currentKind === "conclusion") {
      conclusion = conclusion ? `${conclusion}\n\n${body}` : body;
      if (currentTitle) conclusionTitle = currentTitle;
    } else {
      rawSections.push({ title: currentTitle || `模块 ${rawSections.length + 1}`, body });
    }
    buffer = [];
    currentKind = null;
    currentTitle = "";
  };

  for (const line of lines) {
    if (activeFence) {
      buffer.push(line);
      if (isFenceClosing(line, activeFence)) activeFence = null;
      continue;
    }
    const fence = detectFenceMarker(line);
    if (fence) {
      activeFence = fence;
      buffer.push(line);
      continue;
    }

    const openMatch = line.match(/^:::(conclusion|section)(?:\[([^\]]+)\])?\s*(.*)$/);
    if (openMatch && !currentKind) {
      currentKind = openMatch[1] as "conclusion" | "section";
      currentTitle = (openMatch[2] || openMatch[3] || "").trim();
      buffer = [];
      continue;
    }

    if (/^:::\s*$/.test(line) && currentKind) {
      commit();
      continue;
    }

    if (currentKind) {
      buffer.push(line);
    }
  }
  if (currentKind) commit();

  if (!conclusion && rawSections.length < 2) return null;
  if (!conclusion && rawSections.length > 0) {
    const first = rawSections.shift()!;
    conclusionTitle = first.title;
    conclusion = first.body;
  }
  if (rawSections.length === 0) return null;

  return buildStructuredResult("directive", undefined, conclusionTitle, conclusion, rawSections);
}

interface RawHeadingHit {
  lineIndex: number;
  level: number;
  title: string;
}

function detectNaturalHeadings(lines: string[]): RawHeadingHit[] {
  const hits: RawHeadingHit[] = [];
  let activeFence: { char: "`" | "~"; length: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (activeFence) {
      if (isFenceClosing(line, activeFence)) activeFence = null;
      continue;
    }
    const fence = detectFenceMarker(line);
    if (fence) {
      activeFence = fence;
      continue;
    }

    const atx = line.match(/^(#{1,3})\s+(.+?)\s*#*$/);
    if (atx) {
      hits.push({
        lineIndex: i,
        level: atx[1].length,
        title: cleanHeadingTitle(atx[2]),
      });
      continue;
    }

    const boldLine = line.match(/^\*\*([^*\n]{2,48})\*\*[：:]?\s*$/);
    if (boldLine) {
      const prevBlank = i === 0 || lines[i - 1].trim() === "" || /^---+$/.test(lines[i - 1].trim());
      const nextNonEmpty = (lines[i + 1] ?? "").trim() || (lines[i + 2] ?? "").trim();
      const followedByBody =
        nextNonEmpty.length > 0 && !/^\*\*[^*\n]{2,48}\*\*[：:]?\s*$/.test(nextNonEmpty);
      if (prevBlank && followedByBody) {
        hits.push({
          lineIndex: i,
          level: 2,
          title: cleanHeadingTitle(boldLine[1]),
        });
      }
    }
  }

  return hits;
}

function buildStructuredResult(
  mode: "directive" | "auto",
  title: string | undefined,
  conclusionTitle: string,
  conclusion: string,
  rawSections: Array<{ title: string; body: string }>,
): StructuredConclusion {
  const sections: StructuredSection[] = rawSections.map((sec, idx) => ({
    id: slugifySectionId(sec.title, idx),
    index: idx + 1,
    title: sec.title,
    body: sec.body,
    badges: countMarkdownMedia(sec.body),
  }));

  const conclusionMedia = countMarkdownMedia(conclusion);
  const stats = sections.reduce(
    (acc, sec) => {
      acc.tableCount += sec.badges.tables;
      acc.imageCount += sec.badges.images;
      acc.codeBlockCount += sec.badges.codeBlocks;
      acc.taskCount += sec.badges.taskItems;
      return acc;
    },
    {
      sectionCount: sections.length,
      tableCount: conclusionMedia.tables,
      imageCount: conclusionMedia.images,
      codeBlockCount: conclusionMedia.codeBlocks,
      taskCount: conclusionMedia.taskItems,
    },
  );

  return {
    mode,
    title,
    conclusionTitle,
    conclusion,
    sections,
    stats,
  };
}

export function parseStructuredConclusion(markdown: string): StructuredConclusion | null {
  const trimmed = markdown.trim();
  if (trimmed.length < 80) return null;

  const directiveParsed = parseDirectiveMode(trimmed);
  if (directiveParsed) return directiveParsed;

  const lines = trimmed.replace(/\r\n?/g, "\n").split("\n");
  const allHits = detectNaturalHeadings(lines);
  if (allHits.length < 2) return null;

  let docTitle: string | undefined;
  let contentStartLine = 0;
  let workingHits = allHits;

  const firstHit = allHits[0];
  if (firstHit.level === 1 && firstHit.lineIndex <= 1) {
    docTitle = firstHit.title;
    contentStartLine = firstHit.lineIndex + 1;
    workingHits = allHits.slice(1);
  }

  if (workingHits.length < 2) return null;

  const minLevel = Math.min(...workingHits.map((hit) => hit.level));
  const sectionHits = workingHits.filter((hit) => hit.level === minLevel);
  if (sectionHits.length < 2) return null;

  const preamble = lines
    .slice(contentStartLine, sectionHits[0].lineIndex)
    .join("\n")
    .replace(/^---+\s*$/gm, "")
    .trim();

  const rawSections: Array<{ title: string; body: string }> = [];
  for (let i = 0; i < sectionHits.length; i++) {
    const start = sectionHits[i].lineIndex + 1;
    const end = i + 1 < sectionHits.length ? sectionHits[i + 1].lineIndex : lines.length;
    const body = lines
      .slice(start, end)
      .join("\n")
      .replace(/^\s*---+\s*$/gm, "")
      .trim();
    if (!body) continue;
    rawSections.push({
      title: sectionHits[i].title || `模块 ${rawSections.length + 1}`,
      body,
    });
  }

  if (rawSections.length < 2) return null;

  let conclusionTitle = "核心结论";
  let conclusion: string;
  let remaining = rawSections;

  const explicitIdx = rawSections.findIndex((sec) => CONCLUSION_HEADING_RE.test(sec.title));
  if (explicitIdx !== -1 && rawSections.length >= 2) {
    const picked = rawSections[explicitIdx];
    conclusionTitle = picked.title;
    conclusion = preamble ? `${preamble}\n\n${picked.body}` : picked.body;
    remaining = rawSections.filter((_, idx) => idx !== explicitIdx);
  } else if (preamble.length >= 16) {
    conclusion = preamble;
  } else {
    const bulletSummary = rawSections
      .slice(0, 5)
      .map((sec, idx) => `${idx + 1}. **${sec.title}**`)
      .join("\n");
    conclusionTitle = "结论总览";
    conclusion = `本回复共拆分为 **${rawSections.length}** 个核心模块：\n\n${bulletSummary}`;
  }

  if (remaining.length === 0) return null;
  return buildStructuredResult("auto", docTitle, conclusionTitle, conclusion, remaining);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInlineMarkdownToHtml(raw: string): string {
  const codeSpans: string[] = [];
  let text = raw.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codeSpans.push(`<code>${escapeHtml(code)}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });

  text = escapeHtml(text);

  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt: string, url: string) => {
    const unescapedUrl = url.replace(/&amp;/g, "&");
    if (!isSafeImageUrl(unescapedUrl)) return `<span>[${alt || "图片已拦截"}]</span>`;
    return `<figure class="md-figure"><img src="${escapeHtml(unescapedUrl)}" alt="${alt}" loading="lazy" />${alt ? `<figcaption>${alt}</figcaption>` : ""}</figure>`;
  });

  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => {
    const unescapedUrl = url.replace(/&amp;/g, "&");
    if (!isSafeLinkUrl(unescapedUrl)) return label;
    return `<a href="${escapeHtml(unescapedUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx: string) => codeSpans[Number(idx)] ?? "");
}

function renderMarkdownFragmentToSafeHtml(markdown: string): string {
  const blocks = splitMarkdownBlocks(markdown);
  const htmlParts: string[] = [];

  for (const block of blocks) {
    const lines = block.split("\n");
    const first = lines[0];

    const fence = detectFenceMarker(first);
    if (fence) {
      const lang = first.trim().slice(fence.length).trim().split(/\s+/)[0] || "text";
      const bodyLines = lines.slice(1);
      if (bodyLines.length > 0 && isFenceClosing(bodyLines[bodyLines.length - 1], fence)) {
        bodyLines.pop();
      }
      htmlParts.push(
        `<div class="code-wrap"><div class="code-lang">${escapeHtml(lang)}</div><pre><code>${escapeHtml(bodyLines.join("\n"))}</code></pre></div>`,
      );
      continue;
    }

    const headingMatch = first.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch && lines.length === 1) {
      const lvl = Math.min(6, Math.max(2, headingMatch[1].length + 1));
      htmlParts.push(`<h${lvl}>${renderInlineMarkdownToHtml(headingMatch[2])}</h${lvl}>`);
      continue;
    }

    if (
      lines.length >= 2 &&
      lines[0].includes("|") &&
      /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(lines[1])
    ) {
      const splitCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim());
      const headers = splitCells(lines[0]);
      const bodyRows = lines.slice(2).filter((line) => line.includes("|")).map(splitCells);
      const thead = `<thead><tr>${headers.map((head) => `<th>${renderInlineMarkdownToHtml(head)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdownToHtml(cell)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      htmlParts.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    if (lines.every((line) => /^\s*>\s?/.test(line))) {
      const inner = lines.map((line) => line.replace(/^\s*>\s?/, "")).join("\n");
      htmlParts.push(`<blockquote>${renderInlineMarkdownToHtml(inner).replace(/\n/g, "<br/>")}</blockquote>`);
      continue;
    }

    if (lines.every((line) => /^\s*[-*+]\s+/.test(line))) {
      const items = lines.map((line) => {
        const task = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
        if (task) {
          const checked = task[1].toLowerCase() === "x" ? " checked" : "";
          return `<li class="task-item"><input type="checkbox" disabled${checked} /> ${renderInlineMarkdownToHtml(task[2])}</li>`;
        }
        return `<li>${renderInlineMarkdownToHtml(line.replace(/^\s*[-*+]\s+/, ""))}</li>`;
      });
      htmlParts.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (lines.every((line) => /^\s*\d+\.\s+/.test(line))) {
      const items = lines.map(
        (line) => `<li>${renderInlineMarkdownToHtml(line.replace(/^\s*\d+\.\s+/, ""))}</li>`,
      );
      htmlParts.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    htmlParts.push(`<p>${renderInlineMarkdownToHtml(block).replace(/\n/g, "<br/>")}</p>`);
  }

  return htmlParts.join("\n");
}

export function exportStructuredReportHtml(
  parsed: StructuredConclusion,
  options: {
    title?: string;
    fileChanges?: TurnFileChangeSummary | null;
    generatedAt?: string;
  } = {},
): string {
  const reportTitle = options.title || parsed.title || "AI 结构化结论报告";
  const generatedAt = options.generatedAt || new Date().toLocaleString("zh-CN");
  const fileChanges = options.fileChanges;

  const metaBadges = [
    `<span class="chip">${parsed.stats.sectionCount} 个功能模块</span>`,
    parsed.stats.tableCount > 0 ? `<span class="chip">${parsed.stats.tableCount} 个表格</span>` : "",
    parsed.stats.imageCount > 0 ? `<span class="chip">${parsed.stats.imageCount} 张图片</span>` : "",
    parsed.stats.codeBlockCount > 0 ? `<span class="chip">${parsed.stats.codeBlockCount} 段代码</span>` : "",
    fileChanges && fileChanges.fileCount > 0
      ? `<span class="chip chip-diff">代码修改 ${fileChanges.fileCount} 文件 (+${fileChanges.added} / -${fileChanges.removed})</span>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const tocHtml = parsed.sections
    .map(
      (sec) =>
        `<a class="toc-pill" href="#${escapeHtml(sec.id)}"><span class="toc-num">${String(sec.index).padStart(2, "0")}</span>${escapeHtml(sec.title)}</a>`,
    )
    .join("");

  const sectionsHtml = parsed.sections
    .map((sec) => {
      const subBadges = [
        sec.badges.tables ? `<span>表×${sec.badges.tables}</span>` : "",
        sec.badges.images ? `<span>图×${sec.badges.images}</span>` : "",
        sec.badges.codeBlocks ? `<span>码×${sec.badges.codeBlocks}</span>` : "",
      ]
        .filter(Boolean)
        .join("");

      return `<section class="module-card" id="${escapeHtml(sec.id)}">
  <header class="module-head">
    <div class="module-title"><span class="module-num">${String(sec.index).padStart(2, "0")}</span><h3>${escapeHtml(sec.title)}</h3></div>
    ${subBadges ? `<div class="module-badges">${subBadges}</div>` : ""}
  </header>
  <div class="module-body">${renderMarkdownFragmentToSafeHtml(sec.body)}</div>
</section>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(reportTitle)}</title>
  <style>
    :root { color-scheme: light dark; --bg: #0b0f17; --surface: #131924; --elev: #1b2333; --border: #273247; --text: #e6edf7; --muted: #94a3b8; --accent: #38bdf8; }
    @media (prefers-color-scheme: light) {
      :root { --bg: #f8fafc; --surface: #ffffff; --elev: #f1f5f9; --border: #e2e8f0; --text: #0f172a; --muted: #475569; --accent: #0284c7; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); padding: 28px 16px 48px; }
    .container { max-width: 960px; margin: 0 auto; }
    .page-header { margin-bottom: 18px; }
    .page-header h1 { margin: 0 0 8px; font-size: 22px; }
    .meta-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; color: var(--muted); font-size: 12px; }
    .chip { background: var(--elev); border: 1px solid var(--border); border-radius: 999px; padding: 2px 10px; font-size: 12px; color: var(--text); }
    .chip-diff { border-color: var(--accent); color: var(--accent); }
    .conclusion-card { background: var(--surface); border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: 10px; padding: 16px 18px; margin-bottom: 16px; }
    .conclusion-label { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--accent); font-weight: 700; margin-bottom: 6px; }
    .toc { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 18px; }
    .toc-pill { text-decoration: none; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 5px 10px; font-size: 12px; display: inline-flex; gap: 6px; align-items: center; }
    .toc-pill:hover { border-color: var(--accent); }
    .toc-num, .module-num { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11px; color: var(--accent); font-weight: 700; }
    .module-card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; margin-bottom: 14px; overflow: hidden; }
    .module-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 16px; background: var(--elev); border-bottom: 1px solid var(--border); }
    .module-title { display: flex; align-items: center; gap: 8px; }
    .module-title h3 { margin: 0; font-size: 15px; }
    .module-badges { display: flex; gap: 6px; font-size: 11px; color: var(--muted); }
    .module-badges span { border: 1px solid var(--border); border-radius: 4px; padding: 1px 6px; }
    .module-body { padding: 14px 16px; }
    .table-wrap { overflow-x: auto; margin: 10px 0; border: 1px solid var(--border); border-radius: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { border-bottom: 1px solid var(--border); padding: 8px 10px; text-align: left; }
    th { background: var(--elev); font-weight: 600; }
    .code-wrap { margin: 10px 0; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .code-lang { background: var(--elev); color: var(--muted); font-size: 11px; text-transform: uppercase; padding: 4px 10px; border-bottom: 1px solid var(--border); }
    pre { margin: 0; padding: 12px; overflow-x: auto; background: var(--bg); font: 12px/1.55 ui-monospace, SFMono-Regular, monospace; }
    code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: .92em; background: var(--elev); padding: 1px 5px; border-radius: 4px; }
    pre code { background: none; padding: 0; }
    blockquote { margin: 10px 0; padding: 6px 12px; border-left: 3px solid var(--accent); color: var(--muted); background: var(--elev); border-radius: 0 6px 6px 0; }
    .md-figure { margin: 12px 0; text-align: center; }
    .md-figure img { max-width: 100%; border-radius: 8px; border: 1px solid var(--border); }
    .md-figure figcaption { font-size: 12px; color: var(--muted); margin-top: 6px; }
    ul, ol { padding-left: 20px; }
    li.task-item { list-style: none; margin-left: -18px; }
    a { color: var(--accent); }
  </style>
</head>
<body>
  <main class="container">
    <header class="page-header">
      <h1>${escapeHtml(reportTitle)}</h1>
      <div class="meta-row">
        <span>生成时间：${escapeHtml(generatedAt)}</span>
        ${metaBadges}
      </div>
    </header>
    <article class="conclusion-card">
      <div class="conclusion-label">${escapeHtml(parsed.conclusionTitle)}</div>
      ${renderMarkdownFragmentToSafeHtml(parsed.conclusion)}
    </article>
    <nav class="toc" aria-label="功能点导航">${tocHtml}</nav>
    ${sectionsHtml}
  </main>
</body>
</html>`;
}
