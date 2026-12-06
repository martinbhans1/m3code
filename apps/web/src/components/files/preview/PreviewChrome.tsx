import { LoaderCircle } from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

/** Small shared pieces of every preview: loading, errors and one-line notices. */

export function PreviewLoading({ label }: { label?: string | undefined }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
      <LoaderCircle className="size-5 animate-spin" />
      {label ? <span className="text-xs">{label}</span> : null}
    </div>
  );
}

export function PreviewError({
  message,
  onRetry,
  children,
}: {
  message: string;
  onRetry?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="max-w-md text-xs leading-relaxed text-destructive">{message}</p>
      {children}
      {onRetry ? (
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function PreviewNotice({
  children,
  tone = "info",
  className,
}: {
  children: React.ReactNode;
  tone?: "info" | "warning";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "shrink-0 border-b px-3 py-1.5 text-[11px]",
        tone === "warning"
          ? "border-amber-500/20 bg-amber-500/8 text-amber-700 dark:text-amber-300"
          : "border-border/60 bg-muted/30 text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A row of tabs (sheets, tables) that scrolls sideways when there are many. */
export function PreviewTabs<T extends string>({
  items,
  selected,
  onSelect,
  label,
}: {
  items: ReadonlyArray<{
    readonly id: T;
    readonly label: string;
    readonly detail?: string | undefined;
  }>;
  selected: T;
  onSelect: (id: T) => void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/60 px-2 py-1"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={item.id === selected}
          onClick={() => onSelect(item.id)}
          className={cn(
            "shrink-0 rounded px-2 py-0.5 text-xs whitespace-nowrap hover:bg-accent",
            item.id === selected
              ? "bg-accent font-medium text-foreground"
              : "text-muted-foreground",
          )}
        >
          {item.label}
          {item.detail ? (
            <span className="ml-1.5 text-muted-foreground/70 tabular-nums">{item.detail}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
