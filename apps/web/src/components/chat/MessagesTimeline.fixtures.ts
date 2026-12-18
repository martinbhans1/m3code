import { EnvironmentId } from "@t3tools/contracts";
import { createRef, type ComponentProps } from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { vi } from "vite-plus/test";
import type { MessagesTimeline } from "./MessagesTimeline";

export function buildProps(): Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> {
  return {
    isWorking: false,
    activeTurnInProgress: false,
    activeTurnStartedAt: null,
    listRef: createRef<LegendListRef | null>(),
    latestTurn: null,
    turnDiffSummaryByAssistantMessageId: new Map(),
    routeThreadKey: "environment-local:thread-1",
    onOpenTurnDiff: vi.fn(),
    revertTurnCountByUserMessageId: new Map(),
    onRevertUserMessage: vi.fn(),
    isRevertingCheckpoint: false,
    onImageExpand: vi.fn(),
    activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
    markdownCwd: undefined,
    resolvedTheme: "dark" as const,
    timestampFormat: "24-hour" as const,
    workspaceRoot: undefined,
    onIsAtEndChange: vi.fn(),
  };
}
