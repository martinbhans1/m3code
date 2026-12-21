import { Alert } from "react-native";
import {
  buildPendingUserInputAnswers,
  partialAnswers,
  togglePendingUserInputOptionSelection,
  setPendingUserInputCustomAnswer,
} from "@t3tools/shared/pendingUserInput";
import type { UserInputQuestion } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useCallback, useMemo, useState } from "react";

import { derivePendingSecretRequests } from "@t3tools/client-runtime";
import { ApprovalRequestId, CommandId, type ProviderApprovalDecision } from "@t3tools/contracts";
import { Atom } from "effect/unstable/reactivity";

import { scopedRequestKey } from "../lib/scopedEntities";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  type PendingUserInputDraftAnswer,
} from "../lib/threadActivity";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "./atom-registry";
import { getEnvironmentClient } from "./environment-session-registry";
import { useSelectedThreadDetail } from "./use-thread-detail";
import { useThreadSelection } from "./use-thread-selection";

const userInputDraftsByRequestKeyAtom = Atom.make<
  Record<string, Record<string, PendingUserInputDraftAnswer>>
>({}).pipe(Atom.keepAlive, Atom.withLabel("mobile:user-input-drafts"));

function setUserInputDraftOption(
  requestKey: string,
  question: UserInputQuestion,
  label: string,
): void {
  const current = appAtomRegistry.get(userInputDraftsByRequestKeyAtom);
  appAtomRegistry.set(userInputDraftsByRequestKeyAtom, {
    ...current,
    [requestKey]: {
      ...current[requestKey],
      [question.id]: togglePendingUserInputOptionSelection(
        question,
        current[requestKey]?.[question.id],
        label,
      ),
    },
  });
}

function setUserInputDraftCustomAnswer(
  requestKey: string,
  questionId: string,
  customAnswer: string,
): void {
  const current = appAtomRegistry.get(userInputDraftsByRequestKeyAtom);
  appAtomRegistry.set(userInputDraftsByRequestKeyAtom, {
    ...current,
    [requestKey]: {
      ...current[requestKey],
      [questionId]: setPendingUserInputCustomAnswer(
        current[requestKey]?.[questionId],
        customAnswer,
      ),
    },
  });
}

export function useSelectedThreadRequests() {
  const { selectedThread: selectedThreadShell } = useThreadSelection();
  const selectedThread = useSelectedThreadDetail();
  const userInputDraftsByRequestKey = useAtomValue(userInputDraftsByRequestKeyAtom);
  const [respondingApprovalId, setRespondingApprovalId] = useState<ApprovalRequestId | null>(null);
  const [respondingUserInputId, setRespondingUserInputId] = useState<ApprovalRequestId | null>(
    null,
  );

  const selectedThreadActivities = selectedThread?.activities ?? null;
  const selectedThreadLatestTurn = selectedThread?.latestTurn ?? null;
  const activePendingApprovals = useMemo(
    () => (selectedThreadActivities ? derivePendingApprovals(selectedThreadActivities) : []),
    [selectedThreadActivities],
  );
  const activePendingApproval = activePendingApprovals[0] ?? null;
  const activePendingUserInputs = useMemo(
    () => (selectedThreadActivities ? derivePendingUserInputs(selectedThreadActivities) : []),
    [selectedThreadActivities],
  );
  const [picked, setPicked] = useState<ApprovalRequestId | null>(null);
  const activePendingUserInput =
    activePendingUserInputs.find((item) => item.requestId === picked) ??
    activePendingUserInputs[0] ??
    null;
  const pendingSecretRequests = useMemo(
    () =>
      selectedThreadActivities
        ? derivePendingSecretRequests(selectedThreadActivities, selectedThreadLatestTurn)
        : [],
    [selectedThreadActivities, selectedThreadLatestTurn],
  );
  const activePendingUserInputDrafts =
    activePendingUserInput && selectedThreadShell
      ? (userInputDraftsByRequestKey[
          scopedRequestKey(selectedThreadShell.environmentId, activePendingUserInput.requestId)
        ] ?? {})
      : {};
  const activePendingUserInputAnswers = activePendingUserInput
    ? buildPendingUserInputAnswers(activePendingUserInput.questions, activePendingUserInputDrafts)
    : null;

  const onSelectUserInputOption = useCallback(
    (requestId: ApprovalRequestId, questionId: string, label: string) => {
      if (!selectedThreadShell) {
        return;
      }

      const requestKey = scopedRequestKey(selectedThreadShell.environmentId, requestId);
      const question = activePendingUserInput?.questions.find((item) => item.id === questionId);
      if (question && activePendingUserInput?.requestId === requestId)
        setUserInputDraftOption(requestKey, question, label);
    },
    [selectedThreadShell, activePendingUserInput],
  );

  const onChangeUserInputCustomAnswer = useCallback(
    (requestId: ApprovalRequestId, questionId: string, customAnswer: string) => {
      if (!selectedThreadShell) {
        return;
      }

      const requestKey = scopedRequestKey(selectedThreadShell.environmentId, requestId);
      setUserInputDraftCustomAnswer(requestKey, questionId, customAnswer);
    },
    [selectedThreadShell],
  );

  const onRespondToApproval = useCallback(
    async (requestId: ApprovalRequestId, decision: ProviderApprovalDecision) => {
      if (!selectedThreadShell) {
        return;
      }

      const client = getEnvironmentClient(selectedThreadShell.environmentId);
      if (!client) {
        return;
      }

      setRespondingApprovalId(requestId);
      try {
        await client.orchestration.dispatchCommand({
          type: "thread.approval.respond",
          commandId: CommandId.make(uuidv4()),
          threadId: selectedThreadShell.id,
          requestId,
          decision,
          createdAt: new Date().toISOString(),
        });
      } finally {
        setRespondingApprovalId((current) => (current === requestId ? null : current));
      }
    },
    [selectedThreadShell],
  );

  const onSubmitUserInput = useCallback(
    async (partial = false) => {
      const answers =
        partial && activePendingUserInput?.responseMode === "message"
          ? partialAnswers(activePendingUserInput.questions, activePendingUserInputDrafts)
          : activePendingUserInputAnswers;
      if (!selectedThreadShell || !activePendingUserInput || !answers) {
        return;
      }

      const client = getEnvironmentClient(selectedThreadShell.environmentId);
      if (!client) return Alert.alert("Reconnect to send answers");

      setRespondingUserInputId(activePendingUserInput.requestId);
      try {
        await client.orchestration.dispatchCommand({
          type: "thread.user-input.respond",
          commandId: CommandId.make(uuidv4()),
          threadId: selectedThreadShell.id,
          requestId: activePendingUserInput.requestId,
          answers,
          createdAt: new Date().toISOString(),
        });
      } catch {
        Alert.alert(
          "Could not send answers",
          "Your answers are still here. Reconnect and try again.",
        );
      } finally {
        setRespondingUserInputId((current) =>
          current === activePendingUserInput.requestId ? null : current,
        );
      }
    },
    [
      activePendingUserInput,
      activePendingUserInputAnswers,
      activePendingUserInputDrafts,
      selectedThreadShell,
    ],
  );

  const dismiss = async (requestIds: [ApprovalRequestId, ...ApprovalRequestId[]]) => {
    if (!selectedThreadShell || !activePendingUserInput) return;
    const client = getEnvironmentClient(selectedThreadShell.environmentId);
    if (!client) return Alert.alert("Reconnect to cancel questions");
    setRespondingUserInputId(activePendingUserInput.requestId);
    try {
      await client.orchestration.dispatchCommand({
        type: "thread.user-input.dismiss",
        threadId: selectedThreadShell.id,
        commandId: CommandId.make(uuidv4()),
        requestIds,
      });
    } catch {
      Alert.alert("Could not cancel questions", "Check your connection and try again.");
    } finally {
      setRespondingUserInputId(null);
    }
  };
  return {
    questionQueue: { items: activePendingUserInputs, pick: setPicked, dismiss },
    activePendingApproval,
    activePendingUserInput,
    activePendingUserInputDrafts,
    activePendingUserInputAnswers,
    respondingApprovalId,
    respondingUserInputId,
    pendingSecretRequests,
    onRespondToApproval,
    onSelectUserInputOption,
    onChangeUserInputCustomAnswer,
    onSubmitUserInput,
  };
}
