import type { ProjectThreadTag, ScopedProjectRef } from "@t3tools/contracts";
import {
  approvedThreadTags,
  normalizeThreadTagName,
  parseThreadTagList,
  planThreadTagEdit,
  proposedThreadTags,
  type ThreadTagEdit,
} from "@t3tools/shared/threadTags";
import { CheckIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { readEnvironmentApi } from "../environmentApi";
import { useSidebarThreadFilterStore } from "../sidebarThreadFilter";
import { newCommandId } from "../lib/utils";
import type { SidebarThreadSummary } from "../types";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { toastManager } from "./ui/toast";

export interface ThreadTagManagerProject {
  readonly projectKey: string;
  readonly displayName: string;
  readonly vocabulary: readonly ProjectThreadTag[];
  /** Every machine's copy of the project; each keeps its own vocabulary. */
  readonly memberProjectRefs: readonly ScopedProjectRef[];
  /** Live conversations in the project, so a rename can carry them along. */
  readonly threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId" | "id" | "tags">>;
}

/**
 * Where the user owns the tag list: add tags, rule on the ones agents proposed,
 * rename or merge (rename onto an existing name), and list the other names each
 * tag answers to. Every conversation carrying a tag follows the change.
 */
export function ThreadTagManagerDialog({
  open,
  onOpenChange,
  projects,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: readonly ThreadTagManagerProject[];
}) {
  const taggedProjects = projects.filter((project) => project.vocabulary.length > 0);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader className="gap-1.5 pe-10">
          <DialogTitle>Tags</DialogTitle>
          <DialogDescription className="text-xs">
            Agents can only use tags listed here. Rename a tag onto an existing name to merge the
            two; the old name is kept as another name for it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[65vh] space-y-5 overflow-y-auto">
          <AddThreadTags projects={projects} />
          {taggedProjects.length === 0 ? (
            <p className="text-muted-foreground text-sm">No tags yet.</p>
          ) : (
            taggedProjects.map((project) => (
              <section key={project.projectKey} className="space-y-1">
                {taggedProjects.length > 1 ? (
                  <h3 className="font-medium text-muted-foreground text-xs">
                    {project.displayName}
                  </h3>
                ) : null}
                {proposedThreadTags(project.vocabulary).map((tag) => (
                  <ThreadTagProposalRow key={tag.name} project={project} tag={tag} />
                ))}
                {approvedThreadTags(project.vocabulary).map((tag) => (
                  <ThreadTagRow key={tag.name} project={project} tag={tag} />
                ))}
              </section>
            ))
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function AddThreadTags({ projects }: { projects: readonly ThreadTagManagerProject[] }) {
  // Until told otherwise, the project with the most conversations: that is the
  // one that needs filing.
  const busiest = projects.toSorted((a, b) => b.threads.length - a.threads.length)[0];
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [text, setText] = useState("");
  const project = projects.find((entry) => entry.projectKey === projectKey) ?? busiest;
  if (!project) return null;

  const add = async () => {
    const { tags, invalid } = parseThreadTagList(text);
    if (invalid.length > 0) {
      toastManager.add({
        type: "error",
        title: "Some lines are not tags",
        description: `Write each as "name: description". Check: ${invalid.slice(0, 3).join(" / ")}`,
      });
      return;
    }
    if (tags.length === 0) return;
    if (await applyThreadTagEdit(project, { kind: "add", tags })) setText("");
  };

  return (
    <details open={project.vocabulary.length === 0} className="space-y-2">
      <summary className="cursor-pointer font-medium text-xs">Add tags</summary>
      <Textarea
        aria-label="Tags to add"
        className="max-h-60 text-xs"
        rows={4}
        value={text}
        placeholder={"tickets: Support requests and SLA (also: support, helpdesk)"}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex items-center justify-between gap-2">
        <select
          aria-label="Project to add tags to"
          className="rounded-md border bg-background px-2 py-1 text-xs"
          value={project.projectKey}
          onChange={(event) => setProjectKey(event.target.value)}
        >
          {projects.map((entry) => (
            <option key={entry.projectKey} value={entry.projectKey}>
              {entry.displayName}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={text.trim().length === 0} onClick={() => void add()}>
          Add to {project.displayName}
        </Button>
      </div>
    </details>
  );
}

function ThreadTagProposalRow({
  project,
  tag,
}: {
  project: ThreadTagManagerProject;
  tag: ProjectThreadTag;
}) {
  const waiting = tag.proposedFor?.length ?? 0;
  return (
    <div className="flex items-center gap-2 rounded-md bg-accent/50 px-2 py-1 text-xs">
      <span className="shrink-0 text-muted-foreground">Proposed</span>
      <span className="shrink-0 font-medium">{tag.name}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={tag.description}>
        {tag.description}
      </span>
      {waiting > 0 ? (
        <span className="shrink-0 text-muted-foreground tabular-nums">{waiting} waiting</span>
      ) : null}
      <Button
        aria-label={`Approve tag ${tag.name}`}
        size="icon-xs"
        variant="ghost"
        onClick={() => void applyThreadTagEdit(project, { kind: "approve", name: tag.name })}
      >
        <CheckIcon />
      </Button>
      <select
        aria-label={`Merge ${tag.name} into an existing tag`}
        className="w-24 rounded-md border bg-background px-1 py-0.5"
        value=""
        onChange={(event) => {
          void applyThreadTagEdit(project, {
            kind: "rename",
            from: tag.name,
            to: event.target.value,
          });
        }}
      >
        <option value="" disabled>
          Same as…
        </option>
        {approvedThreadTags(project.vocabulary).map((entry) => (
          <option key={entry.name} value={entry.name}>
            {entry.name}
          </option>
        ))}
      </select>
      <Button
        aria-label={`Reject tag ${tag.name}`}
        size="icon-xs"
        variant="ghost"
        onClick={() => void applyThreadTagEdit(project, { kind: "delete", name: tag.name })}
      >
        <XIcon />
      </Button>
    </div>
  );
}

function ThreadTagRow({
  project,
  tag,
}: {
  project: ThreadTagManagerProject;
  tag: ProjectThreadTag;
}) {
  const [name, setName] = useState(tag.name);
  const [description, setDescription] = useState(tag.description);
  const savedAliases = (tag.aliases ?? []).join(", ");
  const [aliases, setAliases] = useState(savedAliases);
  const [editingAliases, setEditingAliases] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [editingDescription, setEditingDescription] = useState(false);
  const count = project.threads.filter((thread) => thread.tags.includes(tag.name)).length;

  // Pick up changes made elsewhere (an agent, another machine) unless the user
  // is typing in that field, so a blur never writes stale text back.
  useEffect(() => {
    if (!editingName) setName(tag.name);
  }, [editingName, tag.name]);
  useEffect(() => {
    if (!editingDescription) setDescription(tag.description);
  }, [editingDescription, tag.description]);
  useEffect(() => {
    if (!editingAliases) setAliases(savedAliases);
  }, [editingAliases, savedAliases]);

  const commitName = () => {
    setEditingName(false);
    const normalized = normalizeThreadTagName(name);
    if (normalized === tag.name || normalized.length === 0) {
      setName(tag.name);
      return;
    }
    void applyThreadTagEdit(project, { kind: "rename", from: tag.name, to: name }).then((ok) => {
      if (!ok) setName(tag.name);
    });
  };
  const commitDescription = () => {
    setEditingDescription(false);
    if (description.trim() === tag.description) return;
    void applyThreadTagEdit(project, { kind: "describe", name: tag.name, description });
  };

  const commitAliases = () => {
    setEditingAliases(false);
    if (aliases.trim() === savedAliases) return;
    void applyThreadTagEdit(project, {
      kind: "alias",
      name: tag.name,
      aliases: aliases.split(","),
    });
  };

  return (
    <div className="grid grid-cols-[9rem_1fr_12rem_auto_auto] items-center gap-2 py-1">
      <Input
        aria-label={`Name of tag ${tag.name}`}
        size="sm"
        value={name}
        onFocus={() => setEditingName(true)}
        onChange={(event) => setName(event.target.value)}
        onBlur={commitName}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <Input
        aria-label={`Description of tag ${tag.name}`}
        size="sm"
        value={description}
        placeholder="What belongs under this tag"
        onFocus={() => setEditingDescription(true)}
        onChange={(event) => setDescription(event.target.value)}
        onBlur={commitDescription}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <Input
        aria-label={`Other names for tag ${tag.name}`}
        size="sm"
        value={aliases}
        placeholder="Other names"
        onFocus={() => setEditingAliases(true)}
        onChange={(event) => setAliases(event.target.value)}
        onBlur={commitAliases}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <span className="w-6 text-right text-muted-foreground text-xs tabular-nums">{count}</span>
      <Button
        aria-label={`Delete tag ${tag.name}`}
        size="icon-xs"
        variant="ghost"
        onClick={() => {
          const message =
            count > 0
              ? `Delete "${tag.name}"? It is removed from ${count} conversation${count === 1 ? "" : "s"}.`
              : `Delete "${tag.name}"?`;
          if (window.confirm(message)) {
            void applyThreadTagEdit(project, { kind: "delete", name: tag.name });
          }
        }}
      >
        <Trash2Icon />
      </Button>
    </div>
  );
}

async function applyThreadTagEdit(
  project: ThreadTagManagerProject,
  edit: ThreadTagEdit,
): Promise<boolean> {
  const plan = planThreadTagEdit(project.vocabulary, project.threads, edit);
  if ("error" in plan) {
    toastManager.add({ type: "error", title: plan.error });
    return false;
  }
  try {
    // Every machine's copy gets the same vocabulary, so the tag lists stop
    // disagreeing the moment the user touches them.
    for (const ref of project.memberProjectRefs) {
      const api = readEnvironmentApi(ref.environmentId);
      if (!api) continue;
      await api.orchestration.dispatchCommand({
        type: "project.meta.update",
        commandId: newCommandId(),
        projectId: ref.projectId,
        threadTags: plan.vocabulary,
      });
    }
    for (const [index, tags] of plan.threadTags) {
      const thread = project.threads[index];
      if (!thread) continue;
      const api = readEnvironmentApi(thread.environmentId);
      if (!api) continue;
      await api.orchestration.dispatchCommand({
        type: "thread.meta.update",
        commandId: newCommandId(),
        threadId: thread.id,
        tags,
      });
    }
    // A filter on the old name would otherwise leave the list empty with no
    // checkbox left to untick.
    if (edit.kind === "rename" || edit.kind === "delete") {
      const from = edit.kind === "rename" ? edit.from : edit.name;
      const to =
        edit.kind === "rename" ? (plan.mergedInto ?? normalizeThreadTagName(edit.to)) : null;
      useSidebarThreadFilterStore.getState().remapTag(project.projectKey, from, to);
    }
    if (plan.mergedInto) {
      toastManager.add({ type: "success", title: `Merged into "${plan.mergedInto}"` });
    }
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Could not update the tag",
      description: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
