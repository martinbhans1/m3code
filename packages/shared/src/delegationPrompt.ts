// The draft stays readable and portable through stashing, queueing and reconnects.
// Only explicit picker tokens are commands. Ordinary @file references stay intact.
export function readCouncilPrefix(value: string) {
  const match = /^\/council(?:\s+\[models:([^\]\n]+)\])?(?:\s+|$)/.exec(value);
  return { length: match?.[0].length ?? 0, ids: match?.[1]?.split(",").map((s) => s.trim()) ?? [] };
}
export function councilPrefix(ids: readonly string[]) {
  return "/council [models:" + ids.join(", ") + "] ";
}
export function delegateToken(id: string, isolated = false) {
  return "[" + (isolated ? "worktree" : "delegate") + ":" + id + "]";
}
export function expandDelegationPrompt(value: string, requestId?: string): string {
  const prefix = readCouncilPrefix(value);
  const lifecycle =
    "Use delegation_status with the returned thread IDs to check results when needed. M3 wakes this conversation on completion or blocked work unless the tool reports notification failure. In that case follow its instructions. Do not poll continuously or relaunch on timeout. Tell the user which models actually started and disclose failures. Never simulate results.";
  if (prefix.length) {
    const roster = prefix.ids.length
      ? "Pass these exact instance/model identifiers as the models array, without substitutions: " +
        JSON.stringify(prefix.ids) +
        ". "
      : "If specific models were requested, resolve them with delegation_models first. ";
    return (
      "The user requested a model council. Use the M3 model_council tool once with a self-contained question and only relevant context. Omit secrets. " +
      roster +
      "Ask for analysis only. " +
      lifecycle +
      " Compare independent evidence, identify agreements and disagreements, then give a recommendation. If unavailable, say so.\n\nQuestion: " +
      (value.slice(prefix.length) || "Review the current conversation and recommend the next step.")
    );
  }
  if (!value.includes("[delegate:") && !value.includes("[worktree:")) return value;
  // Examples in pasted Markdown must not turn into assignments.
  let fence: string | undefined;
  const commands = value
    .split("\n")
    .filter((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence)) fence = undefined;
        return false;
      }
      if (marker) fence = marker;
      return !marker && !/^\s*>/.test(line);
    })
    .join("\n")
    .replace(/`[^`\n]*`/g, " ");
  const targets = Array.from(
    commands.matchAll(/(?:^|\s)\[(delegate|worktree):([^\s\[\]]+\/[^\s\[\]]+)\](?=\s|$)/g),
    (m, i) => ({
      ...(requestId ? { requestId: requestId + "-" + i } : {}),
      model: m[2],
      envMode: m[1] === "worktree" ? "worktree" : "local",
    }),
  );
  if (!targets.length) return value;
  return (
    "The user requested M3 delegation. Use delegate_task for each specified assignment with exactly these model, requestId (when provided) and envMode values: " +
    JSON.stringify(targets) +
    ". Include the relevant context in each brief. Omit secrets. Coordinate shared workspace edits. If the task is missing, ask for clarification. " +
    lifecycle +
    "\n\n" +
    value
  );
}
