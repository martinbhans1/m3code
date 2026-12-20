interface Entry {
  readonly timestamp: number;
  readonly code: string;
  readonly message: string;
}

export function latestPreviewFailure(entries: readonly Entry[], dismissedAt: number) {
  let latest: Entry | undefined;
  for (const entry of entries) {
    if (
      entry.code === "JSRuntimeError" &&
      entry.message.includes("ErrorRecovery fatal exception") &&
      entry.timestamp > (latest?.timestamp ?? dismissedAt)
    ) {
      latest = entry;
    }
  }
  return latest;
}
