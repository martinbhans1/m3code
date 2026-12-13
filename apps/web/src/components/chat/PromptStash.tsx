import { useRef, useState } from "react";
import {
  hasPromptContent,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { savePrompt, savedPrompts, removePrompt, type SavedPrompt } from "../../promptStash";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

export function usePromptStash(target: ComposerThreadTarget, scope: string, focus: () => void) {
  const busy = useRef(false);
  const [choices, setChoices] = useState<SavedPrompt[]>([]);
  const restore = async (entry: SavedPrompt) => {
    if (
      entry.scope !== scope ||
      !useComposerDraftStore.getState().restorePrompt(target, entry.content)
    ) {
      toastManager.add({ type: "warning", title: "Clear or stash the current draft first" });
      return;
    }
    setChoices([]);
    focus();
    try {
      await removePrompt(entry.id);
    } catch {
      toastManager.add({ type: "warning", title: "Draft restored. A copy remains in the stash." });
    }
  };
  const toggle = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const store = useComposerDraftStore.getState();
      const draft = store.getComposerDraft(target);
      if (draft && hasPromptContent(draft)) {
        await savePrompt(scope, draft);
        // A keystroke or send while the write was pending wins.
        const current = store.getComposerDraft(target);
        const clear =
          current &&
          current.prompt === draft.prompt &&
          current.images === draft.images &&
          current.terminalContexts === draft.terminalContexts &&
          current.elementContexts === draft.elementContexts &&
          current.previewAnnotations === draft.previewAnnotations &&
          current.reviewComments === draft.reviewComments;
        if (clear) store.clearComposerContent(target);
        toastManager.add({
          type: "success",
          title: clear ? "Prompt stashed" : "Saved a copy of your earlier draft",
          description: "Press Ctrl+S in an empty composer to restore it.",
        });
      } else {
        const items = await savedPrompts(scope);
        if (items.length === 0)
          toastManager.add({ type: "info", title: "No stashed prompts for this conversation" });
        else if (items.length === 1 && items[0]) await restore(items[0]);
        else setChoices(items);
      }
    } catch {
      toastManager.add({
        type: "error",
        title: "Could not access the prompt stash",
        description: "Check available storage on this device.",
      });
    } finally {
      busy.current = false;
    }
  };
  const visible = choices.filter((entry) => entry.scope === scope);
  return {
    toggle,
    dialog: visible.length ? (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) setChoices([]);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Restore a prompt</DialogTitle>
            <DialogDescription>Choose a draft saved on this device.</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-1">
            {visible.map((entry) => (
              <button
                type="button"
                key={entry.id}
                onClick={() => void restore(entry)}
                className="rounded-lg px-3 py-2 text-left text-sm hover:bg-accent"
              >
                <span className="line-clamp-2 break-words">
                  {entry.content.prompt || entry.content.images[0]?.name || "Attached context"}
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(entry.savedAt).toLocaleString()}
                  {entry.content.images.length ? ` / ${entry.content.images.length} attached` : ""}
                </span>
              </button>
            ))}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    ) : null,
  };
}
