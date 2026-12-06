import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import { type DependencyList, useEffect, useState } from "react";

export type PreviewTaskState<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: T }
  | { readonly status: "error"; readonly message: string };

/**
 * Run a parse or decode after the screen has painted its loading state, so
 * opening a large file never freezes the push animation. Errors become a
 * readable message instead of a crash.
 */
export function usePreviewTask<T>(
  task: () => T | Promise<T>,
  deps: DependencyList,
): PreviewTaskState<T> {
  const [state, setState] = useState<PreviewTaskState<T>>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState({ status: "loading" });
    // One frame for the spinner, then a macrotask so the frame is actually drawn.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        Promise.resolve()
          .then(task)
          .then(
            (value) => {
              if (!cancelled) setState({ status: "ready", value });
            },
            (error: unknown) => {
              if (!cancelled) setState({ status: "error", message: previewErrorMessage(error) });
            },
          );
      }, 0);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, deps);

  return state;
}
