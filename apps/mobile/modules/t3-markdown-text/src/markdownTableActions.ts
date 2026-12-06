import { createContext, useContext, type ReactNode } from "react";

import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

/** A rendered table as plain text: the first row is the header. */
export interface MarkdownTableData {
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  /** Per-column alignment from the header cells ("left", "center", "right"). */
  readonly aligns: ReadonlyArray<string | undefined>;
}

export interface MarkdownTableActionsInput {
  readonly table: MarkdownTableData;
  readonly textStyle: NativeMarkdownTextStyle;
}

/**
 * Lets the app put actions (copy as image, copy as text) under each markdown
 * table. Without a provider, tables draw with no actions.
 */
export type MarkdownTableActionsRenderer = (input: MarkdownTableActionsInput) => ReactNode;

const MarkdownTableActionsContext = createContext<MarkdownTableActionsRenderer | null>(null);

export const MarkdownTableActionsProvider = MarkdownTableActionsContext.Provider;

export function useMarkdownTableActions(): MarkdownTableActionsRenderer | null {
  return useContext(MarkdownTableActionsContext);
}
