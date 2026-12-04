import { formatModelIdLabel } from "@t3tools/shared/model";

/** Which model a subagent ran on, in short; the raw id is a hover away. */
export function SubagentModelBadge({ model }: { model: string }) {
  return (
    <span
      title={model}
      className="shrink-0 self-center rounded border border-border px-1 py-px text-[10px] leading-none text-muted-foreground"
    >
      {formatModelIdLabel(model)}
    </span>
  );
}
