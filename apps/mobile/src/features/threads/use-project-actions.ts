import { useCallback } from "react";

import { EnvironmentScopedProjectShell, type VcsRef } from "@t3tools/client-runtime";
import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type EnvironmentId,
  MessageId,
  ThreadId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts";
import { buildTemporaryWorktreeBranchName, sanitizeFeatureBranchName } from "@t3tools/shared/git";
import { uuidv4 } from "../../lib/uuid";

import type { DraftComposerAttachment } from "../../lib/composerImages";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { resolveStartingModel } from "../../lib/modelOptions";
import { getEnvironmentClient } from "../../state/environment-session-registry";
import { environmentRuntimeManager } from "../../state/use-environment-runtime";
import { vcsRefManager } from "../../state/use-vcs-refs";
import { useQueueTurn } from "../../state/use-mobile-outbox";
import { useRemoteCatalog } from "../../state/use-remote-catalog";
import {
  setPendingConnectionError,
  useRemoteEnvironmentState,
} from "../../state/use-remote-environment-registry";

function useRefreshRemoteData() {
  const { savedConnectionsById } = useRemoteEnvironmentState();

  return useCallback(
    async (environmentIds?: ReadonlyArray<EnvironmentId>) => {
      const targets =
        environmentIds ??
        Object.values(savedConnectionsById).map((connection) => connection.environmentId);

      await Promise.all(
        targets.map(async (environmentId) => {
          const client = getEnvironmentClient(environmentId);
          if (!client) {
            return;
          }

          try {
            const serverConfig = await client.server.getConfig();
            environmentRuntimeManager.patch({ environmentId }, (current) => ({
              ...current,
              serverConfig,
              connectionError: null,
            }));
          } catch (error) {
            environmentRuntimeManager.patch({ environmentId }, (current) => ({
              ...current,
              connectionError:
                error instanceof Error ? error.message : "Failed to refresh remote data.",
            }));
          }
        }),
      );
    },
    [savedConnectionsById],
  );
}

function deriveThreadTitleFromPrompt(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return "New thread";
  }

  const compact = trimmed.replace(/\s+/g, " ");
  return compact.length <= 72 ? compact : `${compact.slice(0, 69).trimEnd()}...`;
}

export function useProjectActions() {
  const { serverConfigByEnvironmentId } = useRemoteCatalog();
  const refreshRemoteData = useRefreshRemoteData();
  const queueTurn = useQueueTurn();

  const onCreateThreadWithOptions = useCallback(
    async (input: {
      readonly project: EnvironmentScopedProjectShell;
      /** "default" lets the computer fill in the Settings default on arrival. */
      readonly modelSelection: ModelSelection | "default";
      readonly envMode: "local" | "worktree";
      readonly branch: string | null;
      readonly worktreePath: string | null;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
      readonly initialMessageText: string;
      readonly initialAttachments: ReadonlyArray<DraftComposerAttachment>;
    }) => {
      const metadata = makeTurnCommandMetadata();
      const threadId = ThreadId.make(metadata.threadId);
      const createdAt = metadata.createdAt;
      const initialMessageText = input.initialMessageText.trim();
      const nextTitle = deriveThreadTitleFromPrompt(input.initialMessageText);

      if (initialMessageText.length === 0) {
        return null;
      }
      if (input.envMode === "worktree" && !input.branch) {
        return null;
      }

      const isWorktree = input.envMode === "worktree";

      const sending = queueTurn(
        input.project.environmentId,
        {
          type: "thread.turn.start",
          commandId: CommandId.make(metadata.commandId),
          threadId,
          message: {
            messageId: MessageId.make(metadata.messageId),
            role: "user",
            text: initialMessageText,
            attachments: input.initialAttachments,
          },
          modelSelection: input.modelSelection,
          titleSeed: nextTitle,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          bootstrap: {
            createThread: {
              projectId: input.project.id,
              title: nextTitle,
              modelSelection: input.modelSelection,
              runtimeMode: input.runtimeMode,
              interactionMode: input.interactionMode,
              branch: input.branch,
              worktreePath: isWorktree ? null : input.worktreePath,
              createdAt,
            },
            ...(isWorktree
              ? {
                  prepareWorktree: {
                    projectCwd: input.project.workspaceRoot,
                    baseBranch: input.branch!,
                    branch: buildTemporaryWorktreeBranchName(uuidv4),
                  },
                  runSetupScript: true,
                }
              : {}),
          },
          createdAt,
        },
        true,
      );
      if (!sending) return null;
      const delivery = await sending;

      // Not awaited: the config stream keeps the phone current, and waiting
      // on a full config round trip here only delayed opening the new chat.
      if (delivery === "sent") void refreshRemoteData([input.project.environmentId]);
      return {
        delivery,
        environmentId: input.project.environmentId,
        threadId,
      };
    },
    [queueTurn, refreshRemoteData],
  );

  const onCreateThread = useCallback(
    async (project: EnvironmentScopedProjectShell) => {
      // No "inherited" model: the project's latest chat is not a chat you are
      // continuing, and following it is how an old chat's model leaked into
      // new ones ahead of the default. Without the model list yet, let the
      // computer fill in the default rather than wait or guess.
      const serverConfig = serverConfigByEnvironmentId[project.environmentId] ?? null;
      const modelSelection = serverConfig
        ? resolveStartingModel(serverConfig, {
            projectDefault: project.defaultModelSelection ?? null,
          })
        : "default";
      if (!modelSelection) {
        setPendingConnectionError(
          "None of the connected accounts is offering a model right now. Check that a provider is enabled and signed in.",
        );
        return null;
      }

      return await onCreateThreadWithOptions({
        project,
        modelSelection,
        envMode: "local",
        branch: null,
        worktreePath: null,
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        initialMessageText: "",
        initialAttachments: [],
      });
    },
    [onCreateThreadWithOptions, serverConfigByEnvironmentId],
  );

  const onListProjectBranches = useCallback(
    async (project: EnvironmentScopedProjectShell): Promise<ReadonlyArray<VcsRef>> => {
      const client = getEnvironmentClient(project.environmentId);
      if (!client) {
        return [];
      }

      try {
        const result = await vcsRefManager.load(
          { environmentId: project.environmentId, cwd: project.workspaceRoot, query: null },
          client.vcs,
          { limit: 100 },
        );
        return (result?.refs ?? []).filter((branch) => !branch.isRemote);
      } catch (error) {
        setPendingConnectionError(
          error instanceof Error ? error.message : "Failed to load branches.",
        );
        return [];
      }
    },
    [],
  );

  const onCreateProjectWorktree = useCallback(
    async (
      project: EnvironmentScopedProjectShell,
      nextWorktree: {
        readonly baseBranch: string;
        readonly newBranch: string;
      },
    ): Promise<{
      readonly branch: string;
      readonly worktreePath: string;
    } | null> => {
      const client = getEnvironmentClient(project.environmentId);
      if (!client) {
        return null;
      }

      try {
        const result = await client.vcs.createWorktree({
          cwd: project.workspaceRoot,
          refName: nextWorktree.baseBranch,
          newRefName: sanitizeFeatureBranchName(nextWorktree.newBranch),
          path: null,
        });
        vcsRefManager.invalidate({
          environmentId: project.environmentId,
          cwd: project.workspaceRoot,
          query: null,
        });
        return {
          branch: result.worktree.refName,
          worktreePath: result.worktree.path,
        };
      } catch (error) {
        setPendingConnectionError(
          error instanceof Error ? error.message : "Failed to create worktree.",
        );
        return null;
      }
    },
    [],
  );

  return {
    onCreateThread,
    onCreateThreadWithOptions,
    onListProjectBranches,
    onCreateProjectWorktree,
    onRefreshProjects: refreshRemoteData,
  };
}
