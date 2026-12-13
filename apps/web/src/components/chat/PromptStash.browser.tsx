import { randomUUID } from "../../lib/utils";
import { scopeThreadRef } from "@t3tools/client-runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { createEmptyThreadDraft, useComposerDraftStore } from "../../composerDraftStore";
import { savePrompt, savedPrompts, removePrompt } from "../../promptStash";

it("round trips files through IndexedDB and protects a newer draft", async () => {
  const scope = randomUUID();
  const target = scopeThreadRef(EnvironmentId.make("test"), ThreadId.make(scope));
  const draft = createEmptyThreadDraft();
  draft.prompt = "Read the report";
  draft.images = [
    {
      id: "file1",
      type: "file",
      name: "report.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      previewUrl: "",
      file: new File(["body"], "report.txt"),
    },
  ];
  await savePrompt(scope, draft);
  const [item] = await savedPrompts(scope);
  if (!item) throw new Error("Prompt missing");
  const store = useComposerDraftStore.getState();
  try {
    expect(await savedPrompts(scope + "-other")).toHaveLength(0);
    store.setPrompt(target, "Newer");
    expect(store.restorePrompt(target, item.content)).toBe(false);
    expect(store.getComposerDraft(target)?.prompt).toBe("Newer");
    store.clearComposerContent(target);
    expect(store.restorePrompt(target, item.content)).toBe(true);
    expect(store.getComposerDraft(target)?.prompt).toBe(draft.prompt);
    expect(await store.getComposerDraft(target)?.images[0]?.file.text()).toBe("body");
  } finally {
    store.clearComposerContent(target);
    await removePrompt(item.id);
  }
  expect(await savedPrompts(scope)).toHaveLength(0);
});
