import { useState } from "react";
import { UsersRoundIcon } from "lucide-react";
import type { ServerProvider } from "@t3tools/contracts";
import { delegationChoices, delegationModelKey } from "@t3tools/shared/modelResolution";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogPopup,
} from "../ui/dialog";
import { getProviderUsageSummary } from "../settings/providerStatus";

type Preset = { name: string; models: string[] };
const storageKey = "m3.councils.v1";
function load(): Preset[] {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? "[]") as unknown;
    return Array.isArray(value)
      ? value.filter(
          (p) =>
            typeof p?.name === "string" &&
            Array.isArray(p.models) &&
            p.models.every((s: unknown) => typeof s === "string"),
        )
      : [];
  } catch {
    return [];
  }
}

export function councilChoices(
  providers: readonly ServerProvider[],
  settings: Parameters<typeof delegationChoices>[1],
) {
  return delegationChoices(providers, settings, { includeBlocked: true }).map(
    ({ selection, quotaBlock }) => {
      const provider = providers.find((p) => p.instanceId === selection.instanceId);
      return {
        id: delegationModelKey(selection),
        model: selection.model,
        account: selection.instanceId,
        provider,
        blocked: quotaBlock,
      };
    },
  );
}
type Choice = ReturnType<typeof councilChoices>[number];
function quota(entry: Choice) {
  const usage = getProviderUsageSummary(entry.provider, Date.now());
  const window = entry.blocked ?? (usage.kind === "measured" ? usage.headline : null);
  if (!window || window.percent == null) return "No quota data";
  const reset = entry.blocked?.resetsAt;
  return (
    Math.round(window.percent) +
    "% used" +
    (reset ? " / resets " + new Date(reset).toLocaleString() : "")
  );
}
export function CouncilPicker({
  choices,
  onInsert,
  onRefresh,
  initial = [],
}: {
  choices: Choice[];
  onInsert?: (ids: string[]) => void;
  onRefresh?: () => void;
  initial?: string[];
}) {
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  function save(next: Preset[]) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setPresets(next);
      setError("");
    } catch {
      setError("Could not save panels on this device.");
    }
  }
  const selected = ids.map((id) => choices.find((e) => e.id === id));
  const ready =
    ids.length >= 2 &&
    ids.length <= 4 &&
    selected.every((e) => e && !e.blocked) &&
    new Set(selected.map((e) => e?.model.toLowerCase())).size === ids.length;
  function toggle(id: string) {
    setIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }
  return (
    <>
      <Button
        type="button"
        variant={onInsert ? "ghost" : "outline"}
        size="sm"
        aria-label={onInsert ? "Choose council models" : "Manage councils"}
        title="Model council"
        onClick={() => {
          setPresets(load());
          setIds(initial);
          setName("");
          setQuery("");
          setError("");
          setOpen(true);
          onRefresh?.();
        }}
      >
        <UsersRoundIcon className="size-4" />
        {onInsert ? <span className="hidden xl:inline">Council</span> : "Manage councils"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Model council</DialogTitle>
            <DialogDescription>
              Choose 2 to 4 different models. Each gives independent advice in a side chat and uses
              its own quota.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-3">
            {presets.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {presets.map((p) => (
                  <Button
                    key={p.name}
                    type="button"
                    size="xs"
                    variant={p.name === name ? "secondary" : "outline"}
                    onClick={() => {
                      setName(p.name);
                      setIds(p.models);
                      setQuery("");
                    }}
                  >
                    {p.name}
                  </Button>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1">
              {ids.map((id, i) => (
                <button
                  type="button"
                  key={id}
                  className="break-all rounded-md bg-muted px-2 py-1 text-xs hover:text-destructive"
                  onClick={() => toggle(id)}
                >
                  {id}
                  {!selected[i]
                    ? " (unavailable)"
                    : selected[i]?.blocked
                      ? " (limit reached)"
                      : ""}{" "}
                  &times;
                </button>
              ))}
            </div>
            <input
              aria-label="Search council models"
              placeholder="Find a model or account"
              className="w-full rounded-md border bg-transparent px-3 py-2 text-sm"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="max-h-[32vh] overflow-y-auto">
              {choices.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Connect a provider in Settings and check your allowed orchestrator models.
                </p>
              )}
              {choices
                .filter((e) => e.id.toLowerCase().includes(query.trim().toLowerCase()))
                .map((e) => (
                  <label
                    key={e.id}
                    className="flex items-center gap-3 rounded-md px-2 py-2 hover:bg-muted has-disabled:opacity-50"
                  >
                    <input
                      type="checkbox"
                      checked={ids.includes(e.id)}
                      disabled={
                        !ids.includes(e.id) &&
                        (!!e.blocked ||
                          ids.length >= 4 ||
                          selected.some(
                            (item) => item?.model.toLowerCase() === e.model.toLowerCase(),
                          ))
                      }
                      onChange={() => toggle(e.id)}
                    />
                    <span className="min-w-0 flex-1 text-sm break-all">
                      {e.model}
                      <span className="block text-xs text-muted-foreground">{e.account}</span>
                    </span>
                    <span className="max-w-36 text-right text-xs text-muted-foreground">
                      {quota(e)}
                    </span>
                  </label>
                ))}
            </div>
            <div className="flex gap-2">
              <input
                className="min-w-0 flex-1 rounded-md border bg-transparent px-2 text-sm"
                aria-label="Panel name"
                placeholder="Panel name"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!name.trim() || !ready}
                onClick={() =>
                  save([
                    ...load().filter((p) => p.name !== name.trim()),
                    { name: name.trim(), models: ids },
                  ])
                }
              >
                {presets.some((p) => p.name === name.trim()) ? "Update" : "Save"}
              </Button>
              {presets.some((p) => p.name === name) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    save(load().filter((p) => p.name !== name));
                    setName("");
                  }}
                >
                  Delete
                </Button>
              )}
            </div>
            {error && <p role="alert">{error}</p>}
            {onInsert && (
              <Button
                type="button"
                disabled={!ready}
                onClick={() => {
                  onInsert(ids);
                  setOpen(false);
                }}
              >
                Add council to draft ({ids.length}/4)
              </Button>
            )}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
