import type { ApprovalRequestId } from "@t3tools/contracts";
import { useState } from "react";
import { countAnsweredPendingUserInputQuestions } from "@t3tools/shared/pendingUserInput";
import { Alert, Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/AppText";
import { cn } from "../../lib/cn";
import type { PendingUserInput, PendingUserInputDraftAnswer } from "../../lib/threadActivity";

export interface PendingUserInputCardProps {
  readonly onStop: (() => Promise<void>) | undefined;
  readonly pendingUserInput: PendingUserInput;
  readonly drafts: Record<string, PendingUserInputDraftAnswer>;
  readonly queue: {
    items: PendingUserInput[];
    pick: (id: ApprovalRequestId) => void;
    dismiss: (ids: [ApprovalRequestId, ...ApprovalRequestId[]]) => Promise<void>;
  };
  readonly answers: Record<string, string | string[]> | null;
  readonly respondingUserInputId: ApprovalRequestId | null;
  readonly onSelectOption: (
    requestId: ApprovalRequestId,
    questionId: string,
    label: string,
  ) => void;
  readonly onChangeCustomAnswer: (
    requestId: ApprovalRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmit: (partial?: boolean) => Promise<void>;
}

export function PendingUserInputCard(props: PendingUserInputCardProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [browse, setBrowse] = useState(false);
  const { queue, pendingUserInput: request } = props;
  const busy = props.respondingUserInputId !== null;
  const optional = request.responseMode === "message";
  const queued = queue.items.filter((item) => item.responseMode === "message");
  const total = queue.items.reduce((sum, item) => sum + item.questions.length, 0);
  const answered = countAnsweredPendingUserInputQuestions(request.questions, props.drafts);
  function cancel(items: PendingUserInput[], stop = false) {
    const first = items[0];
    if (!first) return;
    Alert.alert(
      stop
        ? "Stop and clear questions?"
        : items.length === 1
          ? "Cancel this request?"
          : "Cancel " + items.length + " requests?",
      stop
        ? "Stop the current turn and cancel queued requests without sending answers."
        : "No answers will be sent. Running work continues.",
      [
        { text: "Keep", style: "cancel" },
        {
          text: stop ? "Stop and clear" : "Cancel requests",
          style: "destructive",
          onPress: async () => {
            if (stop) {
              try {
                await props.onStop?.();
              } catch {
                Alert.alert("Could not stop the turn", "Questions have been kept.");
                return;
              }
            }
            await queue.dismiss([first.requestId, ...items.slice(1).map((item) => item.requestId)]);
          },
        },
      ],
    );
  }
  return (
    <View className="gap-2.5 rounded-[20px] border border-neutral-200 bg-neutral-100 p-4 dark:border-white/6 dark:bg-neutral-900">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Pressable
          accessibilityRole="button"
          disabled={busy || queue.items.length === 1}
          onPress={() => setBrowse(!browse)}
        >
          <Text className="font-t3-bold text-sm text-sky-700 dark:text-sky-300">
            {queue.items.length > 1
              ? "Browse " + queue.items.length + " requests (" + total + " questions)"
              : optional
                ? "Optional"
                : "Waiting for answer"}{" "}
            · {answered}/{request.questions.length} answered
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          className="py-2"
          onPress={() => setCollapsed(!collapsed)}
        >
          <Text>{collapsed ? "Show" : "Hide"}</Text>
        </Pressable>
      </View>
      {browse &&
        queue.items.map((item) => (
          <Pressable
            key={item.requestId}
            className="py-2"
            onPress={() => {
              queue.pick(item.requestId);
              setBrowse(false);
              setCollapsed(false);
            }}
          >
            <Text numberOfLines={2}>
              {new Date(item.createdAt).toLocaleTimeString()} · {item.questions[0]?.question}
            </Text>
          </Pressable>
        ))}
      {!collapsed && (
        <>
          {queue.items.length > 1 && (
            <Text className="text-sm text-foreground-muted">
              {optional ? "Optional" : "Waiting for answer"}
            </Text>
          )}
          <View className="flex-row flex-wrap gap-4">
            {props.onStop && queued.length > 0 && (
              <Pressable disabled={busy} onPress={() => cancel(queued, true)}>
                <Text className="py-2 text-sm">Stop and clear</Text>
              </Pressable>
            )}
            {optional && (
              <Pressable disabled={busy} onPress={() => cancel([request])}>
                <Text className="py-2 text-sm">Cancel request</Text>
              </Pressable>
            )}
            {queued.length > (optional ? 1 : 0) && (
              <Pressable disabled={busy} onPress={() => cancel(queued)}>
                <Text className="py-2 text-sm text-red-600 dark:text-red-400">
                  Cancel queued ({queued.length})
                </Text>
              </Pressable>
            )}
          </View>
          {props.pendingUserInput.questions.map((question) => {
            const draft = props.drafts[question.id];
            return (
              <View key={question.id} className="gap-2 pt-1">
                <Text className="font-t3-bold text-xs uppercase tracking-[1px] text-neutral-600 dark:text-neutral-400">
                  {question.header}
                  {question.multiSelect ? " (select one or more)" : ""}
                </Text>
                <Text className="font-sans text-[15px] leading-[21px] text-neutral-950 dark:text-neutral-50">
                  {question.question}
                </Text>
                <View className="flex-row flex-wrap gap-2.5">
                  {question.options.map((option) => {
                    const selected =
                      draft?.selectedOptionLabels?.includes(option.label) &&
                      !draft.customAnswer?.trim().length;
                    return (
                      <Pressable
                        key={option.label}
                        disabled={busy}
                        accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked: Boolean(selected) }}
                        className={cn(
                          "max-w-full rounded-2xl border px-3 py-2.5",
                          selected
                            ? "border-blue-300/50 bg-blue-50 dark:border-blue-400/28 dark:bg-blue-400/14"
                            : "border-neutral-200 bg-white dark:border-white/6 dark:bg-neutral-950/70",
                        )}
                        onPress={() =>
                          props.onSelectOption(
                            props.pendingUserInput.requestId,
                            question.id,
                            option.label,
                          )
                        }
                      >
                        <Text
                          className={cn(
                            "font-t3-bold text-[13px]",
                            selected
                              ? "text-sky-700 dark:text-sky-300"
                              : "text-neutral-600 dark:text-neutral-300",
                          )}
                        >
                          {selected ? "\u2713 " : ""}
                          {option.label}
                        </Text>
                        {option.description && option.description !== option.label ? (
                          <Text className="mt-1 text-sm text-foreground-muted">
                            {option.description}
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
                <TextInput
                  multiline
                  editable={!busy}
                  accessibilityLabel={question.question}
                  style={{ maxHeight: 140 }}
                  value={draft?.customAnswer ?? ""}
                  onChangeText={(value) =>
                    props.onChangeCustomAnswer(props.pendingUserInput.requestId, question.id, value)
                  }
                  placeholder={
                    question.options.length ? "Or write your own answer" : "Write your answer"
                  }
                  className="min-h-[54px] rounded-2xl border border-neutral-200 bg-white px-3.5 py-3 font-sans text-[15px] text-neutral-950 dark:border-white/8 dark:bg-neutral-950/70 dark:text-neutral-50"
                />
                {draft?.savedCustomAnswer && (
                  <Pressable
                    disabled={busy}
                    onPress={() =>
                      props.onChangeCustomAnswer(
                        request.requestId,
                        question.id,
                        draft.savedCustomAnswer ?? "",
                      )
                    }
                  >
                    <Text className="py-2 text-sky-600">Restore typed answer</Text>
                  </Pressable>
                )}
              </View>
            );
          })}
          <Pressable
            className={cn(
              "items-center justify-center rounded-2xl px-4 py-3.5",
              props.answers ? "bg-blue-500" : "bg-neutral-200 dark:bg-neutral-700/60",
            )}
            disabled={
              props.answers === null ||
              props.respondingUserInputId === props.pendingUserInput.requestId
            }
            onPress={() => void props.onSubmit()}
          >
            <Text
              className={cn(
                "font-t3-extrabold text-sm",
                props.answers ? "text-white" : "text-neutral-600 dark:text-neutral-300",
              )}
            >
              {busy ? "Updating..." : "Submit answers"}
            </Text>
          </Pressable>
          {optional && answered > 0 && !props.answers && (
            <Pressable
              disabled={busy}
              onPress={() =>
                Alert.alert(
                  "Send partial answers?",
                  "Unanswered questions will be marked skipped.",
                  [
                    { text: "Back", style: "cancel" },
                    { text: "Send", onPress: () => void props.onSubmit(true) },
                  ],
                )
              }
            >
              <Text className="py-3 text-center">Send partial answers</Text>
            </Pressable>
          )}
        </>
      )}
    </View>
  );
}
