import { useQuery } from "@tanstack/react-query";
import {
  ScheduledTaskList,
  ScheduledTaskResult,
  type ModelSelection,
  type ScheduledTaskAction,
  type ScheduledTaskDefinition,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import { useState, type ComponentProps } from "react";
import {
  resolvePrimaryEnvironmentHttpUrl,
  usePrimaryEnvironmentId,
} from "../../environments/primary";
import { primaryEnvironmentRequestInit } from "../../environments/primary/requestInit";
import { selectProjectsForEnvironment, useStore } from "../../store";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const endpoint = "/api/scheduled-tasks";
const decodeList = Schema.decodeUnknownSync(ScheduledTaskList);
const decodeResult = Schema.decodeUnknownSync(ScheduledTaskResult);
const selectStyle =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm text-foreground";

async function requestTasks(action?: ScheduledTaskAction): Promise<unknown> {
  const response = await fetch(resolvePrimaryEnvironmentHttpUrl(endpoint), {
    ...primaryEnvironmentRequestInit,
    ...(action && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(action),
    }),
  });
  if (!response.ok) {
    throw new Error(
      response.status === 400
        ? await response.text()
        : "Could not access scheduled tasks. Check your connection and permissions.",
    );
  }
  return response.json();
}

function scheduleLabel(task: ScheduledTaskList[number]) {
  const trigger = task.definition.trigger;
  const cadence =
    trigger.kind === "webhook"
      ? "Webhook"
      : trigger.kind === "once"
        ? "Once"
        : `Every ${trigger.minutes} min`;
  if (task.paused) return cadence + " · Paused";
  if (task.nextAt !== null) return cadence + " · Next " + new Date(task.nextAt).toLocaleString();
  return cadence;
}

type Props = Pick<
  ComponentProps<typeof ProviderModelPicker>,
  "instanceEntries" | "modelOptionsByInstance"
> & {
  defaultModel: ModelSelection;
};

export function ScheduledTasksPanel({ defaultModel, ...picker }: Props) {
  const environmentId = usePrimaryEnvironmentId();
  const projects = useStore((state) => selectProjectsForEnvironment(state, environmentId));
  const [model, setModel] = useState(defaultModel);
  const [projectId, setProjectId] = useState("");
  const [kind, setKind] = useState<ScheduledTaskDefinition["trigger"]["kind"]>("once");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [webhook, setWebhook] = useState<string | null>(null);
  const tasks = useQuery({
    queryKey: ["scheduledTasks", environmentId],
    queryFn: async () => decodeList(await requestTasks()),
    enabled: environmentId !== null,
    refetchInterval: 30000,
    retry: false,
    gcTime: 0,
  });
  const project = projects.find((item) => item.id === projectId);
  const save = async (action: ScheduledTaskAction, form?: HTMLFormElement) => {
    setBusy(true);
    setError("");
    try {
      const result = decodeResult(await requestTasks(action));
      if (result.token) setWebhook(result.token);
      if (form) {
        form.reset();
        setProjectId("");
        setKind("once");
      }
      setConfirmDelete(null);
      await tasks.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the task.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsSection title="Scheduled tasks">
        <SettingsRow
          title="New task"
          description="Each run starts a new conversation in the project folder with approvals required. Keep the server running. If it was offline, missed runs catch up once."
        >
          <form
            className="space-y-3 py-4 text-xs"
            onSubmit={(event) => {
              event.preventDefault();
              if (!project || busy || webhook) return;
              const form = event.currentTarget;
              const data = new FormData(form);
              const firstAt = new Date(String(data.get("firstAt"))).getTime();
              const trigger =
                kind === "interval"
                  ? { kind, firstAt, minutes: Number(data.get("minutes")) }
                  : kind === "once"
                    ? { kind, firstAt }
                    : { kind };
              void save(
                {
                  action: "create",
                  definition: {
                    title: String(data.get("title")),
                    prompt: String(data.get("prompt")),
                    projectId: project.id,
                    modelSelection: model,
                    trigger,
                  },
                },
                form,
              );
            }}
          >
            <div className="grid items-end gap-3 sm:grid-cols-2">
              <label className="grid gap-1">
                Task name
                <Input name="title" required maxLength={100} placeholder="Morning review" />
              </label>
              <label className="grid gap-1">
                Project
                <select
                  required
                  className={selectStyle}
                  value={projectId}
                  onChange={(event) => setProjectId(event.target.value)}
                >
                  <option value="">Choose project</option>
                  {projects.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="grid gap-1">
              Prompt
              <Textarea
                name="prompt"
                required
                rows={3}
                maxLength={16000}
                placeholder="Review yesterday’s commits and flag anything that needs my attention."
              />
            </label>
            <div className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1">
                Trigger
                <select
                  className={selectStyle}
                  value={kind}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "once" || value === "interval" || value === "webhook")
                      setKind(value);
                  }}
                >
                  <option value="once">Once</option>
                  <option value="interval">Repeat</option>
                  <option value="webhook">Webhook</option>
                </select>
              </label>
              {kind !== "webhook" && (
                <label className="grid gap-1">
                  First run (local time)
                  <Input nativeInput required type="datetime-local" name="firstAt" />
                </label>
              )}
              {kind === "interval" && (
                <label className="grid w-32 gap-1">
                  Every (minutes)
                  <Input
                    nativeInput
                    type="number"
                    name="minutes"
                    required
                    min={1}
                    max={525600}
                    defaultValue={1440}
                  />
                </label>
              )}
            </div>
            {kind === "webhook" && (
              <p className="text-muted-foreground">
                A POST with a private bearer token starts the saved prompt. Request bodies are
                ignored. One trigger per minute.
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ProviderModelPicker
                {...picker}
                activeInstanceId={model.instanceId}
                model={model.model}
                lockedProvider={null}
                triggerVariant="outline"
                onInstanceModelChange={(id, next) => setModel(createModelSelection(id, next))}
              />
              <Button type="submit" disabled={!project || busy || Boolean(webhook)}>
                Create task
              </Button>
            </div>
          </form>
        </SettingsRow>
        {webhook && (
          <SettingsRow
            title="Save your webhook token now"
            description="It is shown only once. Use a trusted HTTPS endpoint for remote callers."
            control={
              <Button size="sm" variant="outline" onClick={() => setWebhook(null)}>
                Done
              </Button>
            }
          >
            <pre className="mb-4 mt-2 select-text whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">{`POST ${resolvePrimaryEnvironmentHttpUrl(endpoint + "/trigger")}\nAuthorization: Bearer ${webhook}`}</pre>
          </SettingsRow>
        )}
      </SettingsSection>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <SettingsSection
        title="Saved tasks"
        headerAction={
          <Button variant="ghost" size="xs" onClick={() => void tasks.refetch()}>
            Refresh
          </Button>
        }
      >
        {tasks.isError && (
          <p role="alert" className="p-4 text-sm text-destructive">
            Could not load tasks. Check your connection and permissions.
          </p>
        )}
        {tasks.isPending && <p className="p-4 text-sm text-muted-foreground">Loading tasks…</p>}
        {tasks.data?.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">No tasks scheduled.</p>
        )}
        {tasks.data?.map((task) => (
          <SettingsRow
            key={task.id}
            title={<span className="break-all">{task.definition.title}</span>}
            description={scheduleLabel(task)}
            status={
              <>
                <div>
                  {projects.find((item) => item.id === task.definition.projectId)?.name ??
                    "Project unavailable"}{" "}
                  · {task.definition.modelSelection.model}
                </div>
                {task.lastSent !== null && (
                  <div>Sent {new Date(task.lastSent).toLocaleString()}</div>
                )}
                {task.error && <div className="text-destructive">{task.error}</div>}
                <details className="mt-1">
                  <summary className="cursor-pointer">Prompt</summary>
                  <p className="whitespace-pre-wrap break-words">{task.definition.prompt}</p>
                </details>
              </>
            }
            control={
              confirmDelete === task.id ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(null)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => void save({ action: "delete", id: task.id })}
                  >
                    Confirm delete
                  </Button>
                </>
              ) : (
                <>
                  {(task.nextAt !== null || task.definition.trigger.kind === "webhook") && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void save({ action: task.paused ? "resume" : "pause", id: task.id })
                      }
                    >
                      {task.paused ? "Resume" : "Pause"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setConfirmDelete(task.id)}
                  >
                    Delete
                  </Button>
                </>
              )
            }
          />
        ))}
      </SettingsSection>
    </>
  );
}
