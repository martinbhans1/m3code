import { useNavigate, useParams } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { selectProjectByRef, selectSidebarThreadSummaryByRef, useStore } from "../store";
import { resolveThreadRouteRef } from "../threadRoutes";
import { cn } from "../lib/utils";

interface Entry {
  ref: ScopedThreadRef;
  title: string;
  project: string | undefined;
}

interface Selection {
  entries: Entry[];
  index: number;
}

function lookup(ref: ScopedThreadRef): Entry | null {
  const state = useStore.getState();
  const thread = selectSidebarThreadSummaryByRef(state, ref);
  if (!thread || thread.sideChat || thread.archivedAt) return null;
  const project = selectProjectByRef(state, {
    environmentId: ref.environmentId,
    projectId: thread.projectId,
  });
  return { ref, title: thread.title || "Untitled conversation", project: project?.name };
}

// Keep visit order per window. Sidebar "last visited" timestamps mark messages
// read and can be much older than when the conversation was actually opened.
export function RecentThreadSwitcher() {
  const navigate = useNavigate();
  const { environmentId, threadId } = useParams({ strict: false });
  const current = useMemo(
    () => resolveThreadRouteRef({ environmentId, threadId }),
    [environmentId, threadId],
  );
  const history = useRef<ScopedThreadRef[]>([]);
  const [preview, setPreview] = useState<Selection | null>(null);
  useEffect(() => {
    if (!current) return;
    const key = scopedThreadKey(current);
    history.current = [
      current,
      ...history.current.filter((ref) => scopedThreadKey(ref) !== key),
    ].slice(0, 10);
  }, [current]);

  useEffect(() => {
    if (!current) return;
    let selection: Selection | null = null;
    function cancel() {
      if (!selection) return;
      selection = null;
      setPreview(null);
    }
    function keyDown(event: KeyboardEvent) {
      if (selection && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
        return;
      }
      if (
        event.key !== "Tab" ||
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;
      if (!selection) {
        const entries = history.current.map(lookup).filter((entry) => entry !== null);
        if (entries.length < 2) return;
        selection = { entries, index: 0 };
      }
      event.preventDefault();
      event.stopPropagation();
      const { entries, index } = selection;
      selection = {
        entries,
        index: (index + (event.shiftKey ? -1 : 1) + entries.length) % entries.length,
      };
      setPreview(selection);
    }
    function keyUp(event: KeyboardEvent) {
      if (event.key !== "Control" || !selection) return;
      const entry = selection.entries[selection.index];
      cancel();
      if (
        entry &&
        lookup(entry.ref) &&
        current &&
        scopedThreadKey(entry.ref) !== scopedThreadKey(current)
      ) {
        void navigate({ to: "/$environmentId/$threadId", params: entry.ref });
      }
    }
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [current, navigate]);

  if (!preview) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-100 grid place-items-center bg-black/20">
      <div className="w-112 max-w-[90vw] rounded-xl border bg-popover p-2 text-popover-foreground shadow-xl">
        <div className="flex justify-between px-2 py-1 text-muted-foreground text-xs">
          <span>Recent conversations</span>
          <span>Release Ctrl to open</span>
        </div>
        <ul role="listbox" aria-label="Recent conversations" className="space-y-0.5">
          {preview.entries.map(({ ref, title, project }, index) => (
            <li
              key={scopedThreadKey(ref)}
              role="option"
              aria-selected={index === preview.index}
              className={cn(
                "flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm",
                index === preview.index && "bg-accent text-accent-foreground ring-1 ring-ring",
              )}
            >
              <span className="truncate">{title}</span>
              <span className="max-w-36 truncate text-xs opacity-70">{project}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
