import { Link } from "react-router-dom";
import { Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import { botHref, type BotThreadLabel } from "@/lib/bot-nav";
import { useBotThreadLabels } from "./useBotIndex";

const BASE =
  "inline-flex min-w-0 max-w-[8rem] shrink items-center gap-0.5 rounded bg-bg-elevated px-1 py-px text-[9px] leading-tight text-text-tertiary";

/** Small bot-name tag for a session. Plain text inside clickable rows; `link` makes it jump to the bot page. */
export function BotThreadBadge({
  label,
  link = false,
  className,
}: {
  label: BotThreadLabel | null | undefined;
  link?: boolean;
  className?: string;
}) {
  if (!label) return null;
  const title = `机器人：${label.name}`;
  const content = (
    <>
      <Bot className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{label.name}</span>
    </>
  );
  if (link) {
    return (
      <Link
        to={botHref(label.botId)}
        aria-label={title}
        title={title}
        className={cn(BASE, "transition-colors hover:text-accent", className)}
      >
        {content}
      </Link>
    );
  }
  return (
    <span title={title} className={cn(BASE, className)}>
      {content}
    </span>
  );
}

export function BotThreadBadgeFor({ threadId, link, className }: { threadId: string; link?: boolean; className?: string }) {
  const labels = useBotThreadLabels();
  return <BotThreadBadge label={labels.get(threadId)} link={link} className={className} />;
}
