export const OTHER_THREAD_TAG_KEY = "__other__";
const MIN_THREADS_PER_TAG = 2;
const MAX_TAG_LENGTH = 32;
const MAX_TAGS = 4;
const TITLE_TAG_PATTERN = /^\s*([^—–]+?)\s*(?:—|–|--)\s*\S/;
// "Dealy Dev - Mariendal": too common in ordinary titles to start a chip, so a
// spaced single hyphen only joins a chip the dash forms already created.
const LOOSE_TITLE_TAG_PATTERN = /^\s*(.+?)\s+-\s+\S/;

export interface ThreadTag {
  key: string;
  label: string;
  count: number;
}

function tagKeyFromMatch(match: RegExpExecArray | null): string | null {
  const label = match?.[1]?.trim();
  if (!label || label.length > MAX_TAG_LENGTH) return null;
  return label.toLowerCase();
}

export function threadTitleTagKey(title: string): string | null {
  return tagKeyFromMatch(TITLE_TAG_PATTERN.exec(title));
}

function looseThreadTitleTagKey(title: string): string | null {
  return tagKeyFromMatch(LOOSE_TITLE_TAG_PATTERN.exec(title));
}

/** Tags worth a chip, most-used first, plus "Other" when anything is untagged. */
export function deriveThreadTags(titles: readonly string[]): ThreadTag[] {
  const byKey = new Map<string, ThreadTag>();
  for (const title of titles) {
    const key = threadTitleTagKey(title);
    if (!key) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      byKey.set(key, { key, label: TITLE_TAG_PATTERN.exec(title)![1]!.trim(), count: 1 });
    }
  }
  const chipTags = [...byKey.values()].filter((tag) => tag.count >= MIN_THREADS_PER_TAG);
  const chipsByKey = new Map(chipTags.map((tag) => [tag.key, tag]));
  for (const title of titles) {
    if (threadTitleTagKey(title)) continue;
    const looseKey = looseThreadTitleTagKey(title);
    const chip = looseKey ? chipsByKey.get(looseKey) : undefined;
    if (chip) chip.count += 1;
  }
  const tags = chipTags.sort((a, b) => b.count - a.count).slice(0, MAX_TAGS);
  if (tags.length === 0) return [];
  const otherCount = titles.filter(
    (title) => resolveThreadTag(title, tags) === OTHER_THREAD_TAG_KEY,
  ).length;
  return otherCount > 0
    ? [...tags, { key: OTHER_THREAD_TAG_KEY, label: "Other", count: otherCount }]
    : tags;
}

/** Which chip a title falls under, given the chips on show. */
export function resolveThreadTag(title: string, tags: readonly ThreadTag[]): string {
  const isChip = (key: string | null): key is string =>
    key !== null && tags.some((tag) => tag.key === key);
  const key = threadTitleTagKey(title);
  if (isChip(key)) return key;
  if (key === null) {
    const looseKey = looseThreadTitleTagKey(title);
    if (isChip(looseKey)) return looseKey;
  }
  return OTHER_THREAD_TAG_KEY;
}
