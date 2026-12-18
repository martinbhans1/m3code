import { useState } from "react";
import { renderSeedHistoryForThread } from "@t3tools/shared/sessionSeedHistory";
import type { ChatMessage } from "../../types";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogPopup,
} from "../ui/dialog";
export function HandoffPreview({
  from,
  to,
  messages,
}: {
  from: string;
  to: string;
  messages: readonly ChatMessage[];
}) {
  const [open, setOpen] = useState(false);
  const preview = open ? renderSeedHistoryForThread(messages) : undefined;
  return (
    <div
      className="flex items-center justify-between gap-2 px-3 pb-1 text-xs text-muted-foreground"
      role="status"
    >
      <span className="min-w-0 break-words">
        Next turn switches from {from} to {to}. Reattach important files.
      </span>
      <Button size="xs" type="button" variant="outline" onClick={() => setOpen(true)}>
        Preview context
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Context for {to}</DialogTitle>
            <DialogDescription>
              Reconstructed text for a fresh session, based on the messages currently loaded. The
              new prompt is sent separately. Tool output, private reasoning and files stay behind.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {preview ? (
              <>
                <p className="mb-2 text-xs text-muted-foreground">
                  {preview.stats.fullCount} recent / {preview.stats.condensedCount} excerpts /{" "}
                  {preview.stats.droppedCount} omitted
                </p>
                <pre className="max-h-[45vh] overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">
                  {preview.text}
                </pre>
              </>
            ) : (
              <p>No completed exchanges to transfer yet.</p>
            )}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
