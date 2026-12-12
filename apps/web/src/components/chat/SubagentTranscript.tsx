import type {
  EnvironmentId,
  OrchestrationSubagentTranscript,
  OrchestrationSubagentTranscriptEntry,
  ThreadId,
} from "@t3tools/contracts";
import { CheckIcon, LoaderIcon, XIcon } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { cn } from "~/lib/utils";

/** How often an open, still-running subagent is re-read. */
export const SUBAGENT_TRANSCRIPT_POLL_MS = 3_000;

export type LoadSubagentTranscript = () => Promise<OrchestrationSubagentTranscript>;

/** Reads one subagent's working through the thread's environment connection. */
export function subagentTranscriptLoader(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  taskId: string,
): LoadSubagentTranscript {
  return async () => {
    const api = readEnvironmentApi(environmentId);
    if (!api) throw new Error("Not connected");
    return api.orchestration.getSubagentTranscript({ threadId, taskId });
  };
}

function ToolStatusIcon({ status }: { status: "running" | "completed" | "failed" }) {
  if (status === "running") {
    return <LoaderIcon aria-label="Running" className="size-3 shrink-0 animate-spin" />;
  }
  if (status === "failed") {
    return <XIcon aria-label="Failed" className="size-3 shrink-0 text-destructive" />;
  }
  return <CheckIcon aria-label="Done" className="size-3 shrink-0 opacity-70" />;
}

function TranscriptEntry({ entry }: { entry: OrchestrationSubagentTranscriptEntry }) {
  if (entry.kind === "tool") {
    const line = (
      <span className="flex min-w-0 items-center gap-1.5">
        <ToolStatusIcon status={entry.status} />
        <span className="shrink-0 font-medium text-foreground/80">{entry.name}</span>
        <span className="min-w-0 truncate font-mono text-[11px]">{entry.input}</span>
      </span>
    );
    if (!entry.output) return <li>{line}</li>;
    return (
      <li>
        <details>
          <summary className="cursor-pointer list-none">{line}</summary>
          <pre className="mt-0.5 ml-4.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] select-text">
            {entry.output}
          </pre>
        </details>
      </li>
    );
  }
  return (
    <li
      className={cn(
        "whitespace-pre-wrap break-words select-text",
        entry.kind === "text" && "text-foreground",
        entry.kind === "thinking" && "italic",
        entry.kind === "prompt" && "line-clamp-4 border-border border-l-2 pl-2",
      )}
    >
      {entry.kind === "prompt" ? <span className="font-medium not-italic">Brief: </span> : null}
      {entry.text}
    </li>
  );
}

/**
 * A subagent's own working — its brief, what it wrote and thought, and each
 * tool it ran — read on demand. While `live`, it re-reads every few seconds
 * and keeps the newest step in view unless the reader has scrolled up.
 */
export const SubagentTranscript = memo(function SubagentTranscript({
  load,
  live,
}: {
  load: LoadSubagentTranscript;
  live: boolean;
}) {
  const [transcript, setTranscript] = useState<OrchestrationSubagentTranscript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      load()
        .then((next) => {
          if (cancelled) return;
          setTranscript(next);
          setError(null);
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          setError(cause instanceof Error ? cause.message : "Could not read its working");
        })
        .finally(() => {
          if (!cancelled && live) timer = setTimeout(read, SUBAGENT_TRANSCRIPT_POLL_MS);
        });
    };
    read();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [load, live]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && stickToBottomRef.current) element.scrollTop = element.scrollHeight;
  }, [transcript]);

  if (!transcript) {
    return (
      <p className="text-muted-foreground" data-testid="subagent-transcript">
        {error ? `Could not read its working: ${error}` : "Reading its working…"}
      </p>
    );
  }
  if (!transcript.found || transcript.entries.length === 0) {
    return (
      <p className="text-muted-foreground" data-testid="subagent-transcript">
        {transcript.found
          ? "Nothing recorded yet."
          : "Its working is not available. The provider keeps no record of this subagent."}
      </p>
    );
  }
  return (
    <div
      ref={scrollRef}
      data-testid="subagent-transcript"
      className="max-h-96 overflow-y-auto text-muted-foreground"
      onScroll={(event) => {
        const element = event.currentTarget;
        stickToBottomRef.current =
          element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
    >
      {transcript.omittedEntries > 0 ? (
        <p className="mb-1 italic">
          {transcript.omittedEntries} earlier {transcript.omittedEntries === 1 ? "step" : "steps"}{" "}
          not shown
        </p>
      ) : null}
      <ol className="space-y-1">
        {transcript.entries.map((entry, index) => (
          <TranscriptEntry
            key={entry.kind === "tool" ? entry.toolUseId : `${entry.kind}:${entry.at}:${index}`}
            entry={entry}
          />
        ))}
      </ol>
      {error ? <p className="mt-1 text-destructive">Stopped updating: {error}</p> : null}
    </div>
  );
});
