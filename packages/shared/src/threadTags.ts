/**
 * Thread tag vocabulary rules, shared by the server (which enforces them when
 * an agent tags a thread) and the clients (which filter and manage tags).
 *
 * The whole point of tags is that one area of the product gets exactly one
 * name. These helpers make the mechanical variants of a name collapse to the
 * same thing ("Tickets", "ticket", "tickets_page" → one key), and refuse a new
 * tag that is only a spelling variant of an existing one. Semantic synonyms
 * ("support" vs "tickets") are caught by the tag's aliases, which grow on their
 * own: renaming or merging a tag keeps the old name as an alias.
 *
 * Only the user approves tags. Agents propose them, and a proposal cannot be
 * put on a conversation until it is approved.
 */
import type { ProjectThreadTag, ThreadId } from "@t3tools/contracts";

export const THREAD_TAG_MAX_LENGTH = 32;
export const THREAD_TAG_MAX_PER_THREAD = 4;
export const THREAD_GOAL_MAX_LENGTH = 600;

/** Lower-case kebab slug: "Opportunity Detail" → "opportunity-detail". */
export function normalizeThreadTagName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o")
    .replace(/å/g, "a")
    .replace(/[\s_/.]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, THREAD_TAG_MAX_LENGTH)
    .replace(/-$/, "");
}

/**
 * Comparison key that ignores separators and a trailing plural, so
 * "tickets", "ticket" and "tick-et" all collide. Only ever used to detect
 * near-duplicates, never stored.
 */
export function threadTagMatchKey(name: string): string {
  const compact = normalizeThreadTagName(name).replace(/-/g, "");
  if (compact.endsWith("ies") && compact.length > 4) return `${compact.slice(0, -3)}y`;
  if (compact.endsWith("s") && !compact.endsWith("ss") && compact.length > 3) {
    return compact.slice(0, -1);
  }
  return compact;
}

export const approvedThreadTags = (vocabulary: ReadonlyArray<ProjectThreadTag>) =>
  vocabulary.filter((tag) => tag.proposed !== true);

export const proposedThreadTags = (vocabulary: ReadonlyArray<ProjectThreadTag>) =>
  vocabulary.filter((tag) => tag.proposed === true);

/** The existing vocabulary entry a name is a variant or alias of, if any. */
export function findMatchingThreadTag(
  vocabulary: ReadonlyArray<ProjectThreadTag>,
  name: string,
): ProjectThreadTag | undefined {
  const key = threadTagMatchKey(name);
  if (key.length === 0) return undefined;
  return (
    vocabulary.find((tag) => threadTagMatchKey(tag.name) === key) ??
    vocabulary.find((tag) => tag.aliases?.some((alias) => threadTagMatchKey(alias) === key))
  );
}

/** Keep only names approved in the vocabulary, in vocabulary-canonical form, deduplicated. */
export function canonicalizeThreadTags(
  vocabulary: ReadonlyArray<ProjectThreadTag>,
  names: ReadonlyArray<string>,
): { readonly tags: string[]; readonly unknown: string[] } {
  const tags: string[] = [];
  const unknown: string[] = [];
  const approved = approvedThreadTags(vocabulary);
  for (const name of names) {
    const match = findMatchingThreadTag(approved, name);
    if (!match) {
      unknown.push(name);
      continue;
    }
    if (!tags.includes(match.name)) tags.push(match.name);
  }
  return { tags, unknown };
}

/**
 * Add vocabulary entries, skipping any that are a variant of one already there.
 * A second proposal of the same tag adds its conversations to the first.
 */
export function appendThreadTagEntries(
  vocabulary: ReadonlyArray<ProjectThreadTag>,
  additions: ReadonlyArray<ProjectThreadTag>,
): ProjectThreadTag[] {
  const next = [...vocabulary];
  for (const entry of additions) {
    const existing = findMatchingThreadTag(next, entry.name);
    if (!existing) {
      next.push(entry);
    } else if (existing.proposed && entry.proposedFor?.length) {
      const proposedFor = [...new Set([...(existing.proposedFor ?? []), ...entry.proposedFor])];
      next[next.indexOf(existing)] = { ...existing, proposedFor };
    }
  }
  return next;
}

export interface ThreadTagInput {
  readonly name: string;
  readonly description: string;
  readonly aliases?: ReadonlyArray<string> | undefined;
}

/** Turn an agent's suggestions into proposals, or say why one cannot be. */
export function prepareThreadTagProposals(
  vocabulary: ReadonlyArray<ProjectThreadTag>,
  inputs: ReadonlyArray<ThreadTagInput>,
  proposedFor: ReadonlyArray<ThreadId>,
): { readonly proposals: ProjectThreadTag[] } | { readonly error: string } {
  const approved = approvedThreadTags(vocabulary);
  const proposals: ProjectThreadTag[] = [];
  for (const input of inputs) {
    const name = normalizeThreadTagName(input.name);
    const description = input.description.trim();
    if (!name) return { error: `"${input.name}" is not a usable tag name.` };
    const existing = findMatchingThreadTag(approved, name);
    if (existing) {
      return {
        error: `"${input.name}" is already covered by "${existing.name}" (${existing.description || "no description"}). Use that instead of proposing a new tag.`,
      };
    }
    if (!description) {
      return { error: `The proposed tag "${name}" needs a one-line description.` };
    }
    const pending = findMatchingThreadTag(proposedThreadTags(vocabulary), name);
    proposals.push({
      name: pending?.name ?? name,
      description,
      aliases: cleanThreadTagAliases(approved, name, input.aliases ?? []),
      proposed: true,
      proposedFor: [...proposedFor],
    });
  }
  return { proposals };
}

/** Normalized, deduplicated aliases, minus any that already mean this or another tag. */
export function cleanThreadTagAliases(
  others: ReadonlyArray<ProjectThreadTag>,
  name: string,
  aliases: ReadonlyArray<string>,
): string[] {
  const seen = new Set([threadTagMatchKey(name)]);
  const result: string[] = [];
  for (const raw of aliases) {
    const alias = normalizeThreadTagName(raw);
    const key = threadTagMatchKey(alias);
    if (!key || seen.has(key) || findMatchingThreadTag(others, alias)) continue;
    seen.add(key);
    result.push(alias);
  }
  return result;
}

/**
 * Parse a pasted list, one tag per line: `name: description (also: a, b)`.
 * List markers, Markdown emphasis, blank lines and `#` headings are ignored.
 */
export function parseThreadTagList(text: string): {
  readonly tags: ThreadTagInput[];
  readonly invalid: string[];
} {
  const tags: ThreadTagInput[] = [];
  const invalid: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
      .replace(/[*`]/g, "")
      .trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([^:]+):\s*(.*)$/.exec(line);
    if (!match || !normalizeThreadTagName(match[1]!)) {
      invalid.push(rawLine.trim());
      continue;
    }
    const aliases = /\s*\(also:\s*([^)]*)\)\s*$/i.exec(match[2]!);
    tags.push({
      name: match[1]!.trim(),
      description: (aliases ? match[2]!.slice(0, aliases.index) : match[2]!).trim(),
      aliases: aliases ? aliases[1]!.split(",").map((alias) => alias.trim()) : [],
    });
  }
  return { tags, invalid };
}

/** Count how many live threads carry each tag, for the filter menu and tag manager. */
export function countThreadTags(
  threads: ReadonlyArray<{ readonly tags: ReadonlyArray<string> }>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    for (const tag of thread.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return counts;
}

/**
 * The sidebar / thread-list filter, shared by web and mobile so both platforms
 * hide exactly the same conversations.
 *
 * - `hideCompleted` drops threads the user marked done.
 * - `selectedTags` keeps only threads carrying at least one of them; empty
 *   means "no tag filter".
 */
export interface ThreadListFilter {
  readonly hideCompleted: boolean;
  readonly selectedTags: ReadonlyArray<string>;
}

export function threadMatchesListFilter(
  thread: { readonly doneAt: string | null; readonly tags: ReadonlyArray<string> },
  filter: ThreadListFilter,
): boolean {
  if (filter.hideCompleted && thread.doneAt !== null) return false;
  if (filter.selectedTags.length > 0) {
    return thread.tags.some((tag) => filter.selectedTags.includes(tag));
  }
  return true;
}

/** One vocabulary for a group of projects that the UI shows as one (same repo, several machines). */
export function mergeThreadTagVocabularies(
  vocabularies: ReadonlyArray<ReadonlyArray<ProjectThreadTag>>,
): ProjectThreadTag[] {
  const byName = new Map<string, ProjectThreadTag>();
  for (const vocabulary of vocabularies) {
    for (const tag of vocabulary) {
      const seen = byName.get(tag.name);
      // One machine may have approved what another still lists as a proposal.
      if (!seen || (seen.proposed && !tag.proposed)) byName.set(tag.name, tag);
    }
  }
  return [...byName.values()].toSorted((left, right) => left.name.localeCompare(right.name));
}

/** Fold other names into a tag's aliases, e.g. after a merge. */
const absorbThreadTagNames = (
  vocabulary: ReadonlyArray<ProjectThreadTag>,
  into: ProjectThreadTag,
  names: ReadonlyArray<string>,
): ProjectThreadTag => ({
  ...into,
  aliases: cleanThreadTagAliases(
    vocabulary.filter((tag) => tag.name !== into.name),
    into.name,
    [...(into.aliases ?? []), ...names],
  ),
});

/**
 * One edit the user makes to a project's vocabulary, and what it does to the
 * conversations that carry the tag:
 *
 * - rename to a new name: the entry is renamed and every thread follows.
 * - rename onto an existing name (a merge): the old entry disappears and its
 *   threads move under the existing tag — how "support" gets folded into
 *   "tickets" after an agent coined a synonym.
 * - delete: the entry disappears and threads drop the tag (or, for a proposal,
 *   it is rejected).
 * - alias: replace the other names a tag answers to.
 * - approve: a proposal becomes usable, and the conversations that asked get it.
 * - add: approved entries straight from the user. Listing an existing tag
 *   updates it, so an edited list can be pasted again.
 *
 * A rename or merge keeps the old name as an alias, so an agent that reaches for
 * it again lands on the right tag.
 */
export type ThreadTagEdit =
  | { readonly kind: "rename"; readonly from: string; readonly to: string }
  | { readonly kind: "describe"; readonly name: string; readonly description: string }
  | { readonly kind: "delete"; readonly name: string }
  | { readonly kind: "alias"; readonly name: string; readonly aliases: ReadonlyArray<string> }
  | { readonly kind: "approve"; readonly name: string }
  | { readonly kind: "add"; readonly tags: ReadonlyArray<ThreadTagInput> };

export interface ThreadTagEditPlan {
  readonly vocabulary: ProjectThreadTag[];
  /** The tag list each affected thread should end up with, by index into the input. */
  readonly threadTags: ReadonlyMap<number, string[]>;
  /** Set when a rename landed on an existing tag. */
  readonly mergedInto: string | null;
}

export function planThreadTagEdit(
  vocabulary: ReadonlyArray<ProjectThreadTag>,
  threads: ReadonlyArray<{ readonly id?: ThreadId; readonly tags: ReadonlyArray<string> }>,
  edit: ThreadTagEdit,
): ThreadTagEditPlan | { readonly error: string } {
  if (edit.kind === "add") {
    let next = [...vocabulary];
    const threadTags = new Map<number, string[]>();
    for (const entry of edit.tags) {
      const name = normalizeThreadTagName(entry.name);
      if (!name) return { error: `"${entry.name}" is not a usable tag name.` };
      const existing = findMatchingThreadTag(next, name);
      const others = next.filter((tag) => tag !== existing);
      const target: ProjectThreadTag = {
        name: existing?.name ?? name,
        description: entry.description.trim() || existing?.description || "",
        aliases: cleanThreadTagAliases(others, existing?.name ?? name, [
          ...(existing?.aliases ?? []),
          ...(entry.aliases ?? []),
        ]),
      };
      // Listing a pending proposal approves it.
      if (existing?.proposed) addTagToProposers(threads, existing, target.name, threadTags);
      next = existing ? next.map((tag) => (tag === existing ? target : tag)) : [...next, target];
    }
    return { vocabulary: next, threadTags, mergedInto: null };
  }
  if (edit.kind === "alias" || edit.kind === "approve") {
    const tag = vocabulary.find((entry) => entry.name === edit.name);
    if (!tag) return { error: "Unknown tag." };
    const others = vocabulary.filter((entry) => entry !== tag);
    const threadTags = new Map<number, string[]>();
    if (edit.kind === "approve") addTagToProposers(threads, tag, tag.name, threadTags);
    const next =
      edit.kind === "approve"
        ? stripProposal(tag)
        : { ...tag, aliases: cleanThreadTagAliases(others, tag.name, edit.aliases) };
    return {
      vocabulary: vocabulary.map((entry) => (entry === tag ? next : entry)),
      threadTags,
      mergedInto: null,
    };
  }
  if (edit.kind === "describe") {
    if (!vocabulary.some((tag) => tag.name === edit.name)) return { error: "Unknown tag." };
    return {
      vocabulary: vocabulary.map((tag) =>
        tag.name === edit.name ? { ...tag, description: edit.description.trim() } : tag,
      ),
      threadTags: new Map(),
      mergedInto: null,
    };
  }

  const from = edit.kind === "rename" ? edit.from : edit.name;
  const source = vocabulary.find((tag) => tag.name === from);
  if (!source) return { error: "Unknown tag." };
  const sourceNames = [source.name, ...(source.aliases ?? [])];

  let to: string | null = null;
  let mergedInto: string | null = null;
  let nextVocabulary: ProjectThreadTag[];
  if (edit.kind === "rename") {
    const normalized = normalizeThreadTagName(edit.to);
    if (normalized.length === 0) return { error: "Use letters or digits for the name." };
    const others = vocabulary.filter((tag) => tag.name !== from);
    const existing = findMatchingThreadTag(others, normalized);
    if (existing) {
      to = existing.name;
      mergedInto = existing.name;
      const waiting = [
        ...new Set([...(existing.proposedFor ?? []), ...(source.proposedFor ?? [])]),
      ];
      nextVocabulary = others.map((tag) =>
        tag !== existing
          ? tag
          : {
              ...absorbThreadTagNames(others, tag, sourceNames),
              // Two proposals became one; their conversations wait together.
              ...(tag.proposed ? { proposedFor: waiting } : {}),
            },
      );
    } else {
      to = normalized;
      const renamed = absorbThreadTagNames(others, { ...source, name: normalized }, [source.name]);
      nextVocabulary = vocabulary.map((tag) => (tag === source ? renamed : tag));
    }
  } else {
    nextVocabulary = vocabulary.filter((tag) => tag.name !== from);
  }

  const threadTags = new Map<number, string[]>();
  threads.forEach((thread, index) => {
    if (!thread.tags.includes(from)) return;
    const next: string[] = [];
    for (const tag of thread.tags) {
      const mapped = tag === from ? to : tag;
      if (mapped !== null && !next.includes(mapped)) next.push(mapped);
    }
    threadTags.set(index, next);
  });
  if (source.proposed && mergedInto !== null) {
    const target = nextVocabulary.find((tag) => tag.name === mergedInto);
    if (target && !target.proposed) addTagToProposers(threads, source, target.name, threadTags);
  }
  return { vocabulary: nextVocabulary, threadTags, mergedInto };
}

function stripProposal(tag: ProjectThreadTag): ProjectThreadTag {
  const { proposed: _proposed, proposedFor: _proposedFor, ...rest } = tag;
  return rest;
}

/** Give a newly approved tag to the conversations that asked for it. */
function addTagToProposers(
  threads: ReadonlyArray<{ readonly id?: ThreadId; readonly tags: ReadonlyArray<string> }>,
  proposal: ProjectThreadTag,
  tagName: string,
  threadTags: Map<number, string[]>,
): void {
  const waiting = new Set(proposal.proposedFor);
  threads.forEach((thread, index) => {
    if (thread.id === undefined || !waiting.has(thread.id)) return;
    const current = threadTags.get(index) ?? thread.tags;
    if (current.includes(tagName) || current.length >= THREAD_TAG_MAX_PER_THREAD) return;
    threadTags.set(index, [...current, tagName]);
  });
}
