import type { ModelSelection, ProviderOptionDescriptor, ServerConfig } from "@t3tools/contracts";
import {
  getModelSelectionOptionDescriptors,
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
  normalizeModelSlug,
} from "@t3tools/shared/model";

export function modelOptionDescriptors(
  config: ServerConfig | null | undefined,
  selection: ModelSelection | null,
): ReadonlyArray<ProviderOptionDescriptor> {
  const provider = config?.providers.find((entry) => entry.instanceId === selection?.instanceId);
  if (!provider || !selection) return [];
  const caps = provider.models.find(
    (model) =>
      normalizeModelSlug(model.slug, provider.driver) ===
      normalizeModelSlug(selection.model, provider.driver),
  )?.capabilities;
  return getModelSelectionOptionDescriptors(selection, caps).map((descriptor) => {
    // Prompt-injected choices are stored as selections on mobile. The Claude
    // adapter translates them into a prompt prefix before calling the SDK.
    const raw = selection.options?.find((option) => option.id === descriptor.id)?.value;
    return descriptor.type === "select" &&
      typeof raw === "string" &&
      descriptor.promptInjectedValues?.includes(raw) &&
      descriptor.options.some((option) => option.id === raw)
      ? { ...descriptor, currentValue: raw }
      : descriptor;
  });
}

export function setModelOption(
  selection: ModelSelection,
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  id: string,
  value: string | boolean,
): ModelSelection {
  const descriptor = descriptors.find((entry) => entry.id === id);
  if (
    !descriptor ||
    (descriptor.type === "boolean"
      ? typeof value !== "boolean"
      : typeof value !== "string" || !descriptor.options.some((option) => option.id === value))
  )
    return selection;
  return {
    ...selection,
    options: [...(selection.options ?? []).filter((option) => option.id !== id), { id, value }],
  };
}

/** Keep compatible explicit choices when moving between accounts or models. */
export function switchModelSelection(
  config: ServerConfig | null,
  current: ModelSelection,
  next: ModelSelection,
): ModelSelection {
  const currentProvider = config?.providers.find(
    (provider) => provider.instanceId === current.instanceId,
  );
  const nextProvider = config?.providers.find(
    (provider) => provider.instanceId === next.instanceId,
  );
  if (!currentProvider || currentProvider.driver !== nextProvider?.driver) return next;
  const descriptors = modelOptionDescriptors(config, next);
  return (current.options ?? []).reduce(
    (selection, option) => setModelOption(selection, descriptors, option.id, option.value),
    next,
  );
}

export function modelConfigurationLabel(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): string {
  return (
    descriptors
      .flatMap((descriptor) => {
        if (descriptor.type === "boolean")
          return getProviderOptionCurrentValue(descriptor) === true ? [descriptor.label] : [];
        const label = getProviderOptionCurrentLabel(descriptor);
        return label ? [label] : [];
      })
      .join(" · ") || "Configuration"
  );
}

export function modelConfigurationActions(descriptors: ReadonlyArray<ProviderOptionDescriptor>) {
  return descriptors.map((descriptor, index) => ({
    id: `model-option:${index}`,
    title: descriptor.label,
    subtitle: getProviderOptionCurrentLabel(descriptor),
    subactions: (descriptor.type === "boolean"
      ? [
          { id: "false", label: "Off", value: false, isDefault: false },
          { id: "true", label: "On", value: true, isDefault: false },
        ]
      : descriptor.options.map((option) => ({ ...option, value: option.id }))
    ).map((option, choice) => ({
      id: `model-option:${index}:${choice}`,
      title: `${option.label}${option.isDefault ? " (default)" : ""}`,
      state:
        getProviderOptionCurrentValue(descriptor) === option.value ? ("on" as const) : undefined,
    })),
  }));
}

export function modelOptionAction(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  event: string,
): { id: string; value: string | boolean } | null {
  const match = /^model-option:(\d+):(\d+)$/.exec(event);
  if (!match) return null;
  const descriptor = descriptors[Number(match[1])];
  const index = Number(match[2]);
  if (!descriptor) return null;
  const value =
    descriptor.type === "boolean" ? [false, true][index] : descriptor.options[index]?.id;
  return value === undefined ? null : { id: descriptor.id, value };
}

export function modelChangeDisabledReason(input: {
  config: ServerConfig | null;
  current: ModelSelection;
  next: ModelSelection;
  hasStarted: boolean;
  sessionInstanceId: string | null | undefined;
}): string | null {
  if (!input.hasStarted) return null;
  const current = input.config?.providers.find(
    (provider) => provider.instanceId === (input.sessionInstanceId ?? input.current.instanceId),
  );
  const next = input.config?.providers.find(
    (provider) => provider.instanceId === input.next.instanceId,
  );
  if (!current || !next) return "Provider information unavailable";
  if (current.driver !== next.driver) return "Start a new chat to change providers";
  if (
    current.continuation?.groupKey &&
    next.continuation?.groupKey &&
    current.continuation.groupKey !== next.continuation.groupKey
  )
    return "This account cannot continue this chat";
  if (
    (current.requiresNewThreadForModelChange || next.requiresNewThreadForModelChange) &&
    (current.instanceId !== next.instanceId || input.current.model !== input.next.model)
  )
    return "Start a new chat to change models";
  return null;
}
