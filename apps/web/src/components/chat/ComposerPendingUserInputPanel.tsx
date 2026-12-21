import { memo, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { type PendingUserInput } from "../../session-logic";
import {
  derivePendingUserInputProgress,
  type PendingUserInputDraftAnswer,
} from "../../pendingUserInput";
import { CheckIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { ComposerPendingCollapseToggle } from "./ComposerPendingCollapseToggle";

interface QuestionActions {
  running?: boolean;
  onBrowse?: (id: PendingUserInput["requestId"]) => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onPartial?: () => void;
  onSkip?: () => void;
  onCustom?: (id: string, value: string) => void;
}
interface PendingUserInputPanelProps extends QuestionActions {
  pendingUserInputs: PendingUserInput[];
  onDismiss: (requests: PendingUserInput[], stop?: boolean) => void;
  isResponding: boolean;
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  onToggleOption: (questionId: string, optionLabel: string) => void;
}

export const ComposerPendingUserInputPanel = memo(function ComposerPendingUserInputPanel({
  pendingUserInputs,
  onDismiss,
  isResponding,
  answers,
  questionIndex,
  onToggleOption,
  ...actions
}: PendingUserInputPanelProps) {
  if (pendingUserInputs.length === 0) return null;
  const activePrompt = pendingUserInputs[0];
  if (!activePrompt) return null;

  return (
    <ComposerPendingUserInputCard
      key={activePrompt.requestId}
      actions={actions}
      prompt={activePrompt}
      queue={pendingUserInputs}
      onDismiss={onDismiss}
      isResponding={isResponding}
      answers={answers}
      questionIndex={questionIndex}
      onToggleOption={onToggleOption}
    />
  );
});

/**
 * Nothing here ever chooses for the user. Options start unselected, a click
 * only ticks or unticks, and moving to the next question or sending is always
 * an explicit Next/Submit — never a side effect of picking.
 */
const ComposerPendingUserInputCard = memo(function ComposerPendingUserInputCard({
  prompt,
  actions,
  queue,
  onDismiss,
  isResponding,
  answers,
  questionIndex,
  onToggleOption,
}: {
  prompt: PendingUserInput;
  actions: QuestionActions;
  queue: PendingUserInput[];
  onDismiss: PendingUserInputPanelProps["onDismiss"];
  isResponding: boolean;
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  onToggleOption: (questionId: string, optionLabel: string) => void;
}) {
  const progress = derivePendingUserInputProgress(prompt.questions, answers, questionIndex);
  const activeQuestion = progress.activeQuestion;
  // Local, and reset per request because the panel remounts on `requestId`.
  const [isCollapsed, setIsCollapsed] = useState(false);
  const optionsId = useId();
  const optionsRef = useRef<HTMLDivElement>(null);
  const collapseToggleRef = useRef<HTMLButtonElement>(null);

  // Collapsing hides the options with `hidden`. If focus was sitting on one of
  // them it would land back on <body> and the next Tab would restart from the
  // top of the document, so hand it to the toggle instead.
  const handleCollapseToggle = () => {
    const collapsing = !isCollapsed;
    if (collapsing && optionsRef.current?.contains(document.activeElement)) {
      collapseToggleRef.current?.focus();
    }
    setIsCollapsed(collapsing);
  };

  const handleOptionSelection = useEffectEvent((questionId: string, optionLabel: string) => {
    onToggleOption(questionId, optionLabel);
  });

  // Keyboard shortcut: number keys 1-9 toggle the matching option when focus is
  // outside editable fields. Like a click, a shortcut never advances or sends.
  // While the card is collapsed the options are off-screen, so the shortcuts
  // are parked too — otherwise a stray digit answers a question you cannot see.
  useEffect(() => {
    if (!activeQuestion || isResponding || isCollapsed) return;
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (
        target instanceof HTMLElement &&
        target.closest('[contenteditable]:not([contenteditable="false"])')
      ) {
        return;
      }
      const digit = Number.parseInt(event.key, 10);
      if (Number.isNaN(digit) || digit < 1 || digit > 9) return;
      const optionIndex = digit - 1;
      if (optionIndex >= activeQuestion.options.length) return;
      const option = activeQuestion.options[optionIndex];
      if (!option) return;
      event.preventDefault();
      handleOptionSelection(activeQuestion.id, option.label);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [activeQuestion, isResponding, isCollapsed]);

  if (!activeQuestion) {
    return null;
  }

  const cancellable = queue.filter((request) => request.responseMode === "message");
  const canCancel = prompt.responseMode === "message";
  const total = queue.reduce((sum, request) => sum + request.questions.length, 0);
  const customAnswerActive = progress.customAnswer.trim().length > 0;
  const selectedCount = customAnswerActive ? 0 : progress.selectedOptionLabels.length;

  return (
    <div className={cn("px-4 sm:px-5", isCollapsed ? "py-2" : "py-3")}>
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="mr-auto tabular-nums" aria-live="polite">
          {queue.length} {queue.length === 1 ? "request" : "requests"} &middot; {total}{" "}
          {total === 1 ? "question" : "questions"} pending
        </span>
        {queue.length > 1 && actions.onBrowse && (
          <select
            aria-label="Browse pending requests"
            className="min-w-0 max-w-44 rounded-md border bg-background p-1"
            value={prompt.requestId}
            onChange={(e) => actions.onBrowse?.(e.target.value as PendingUserInput["requestId"])}
          >
            {queue.map((item) => (
              <option key={item.requestId} value={item.requestId}>
                {new Date(item.createdAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}{" "}
                · {item.questions[0]?.question.slice(0, 100)}
              </option>
            ))}
          </select>
        )}
        {actions.running && cancellable.length > 0 && (
          <button
            type="button"
            disabled={isResponding}
            className="py-1 hover:text-destructive"
            onClick={() => onDismiss(cancellable, true)}
          >
            Stop and clear
          </button>
        )}
        {canCancel && (
          <button
            type="button"
            className="py-1 hover:text-foreground disabled:opacity-50"
            disabled={isResponding}
            onClick={() => onDismiss([prompt])}
          >
            {prompt.questions.length > 1 ? "Cancel request" : "Cancel"}
          </button>
        )}
        {cancellable.length > (canCancel ? 1 : 0) && (
          <button
            type="button"
            className="py-1 hover:text-destructive disabled:opacity-50"
            disabled={isResponding}
            onClick={() => onDismiss(cancellable)}
          >
            {cancellable.length === queue.length ? "Cancel all" : "Cancel queued"} (
            {cancellable.length})
          </button>
        )}
      </div>
      <div className={cn("flex items-center gap-3", isCollapsed ? "gap-2" : "mb-2")}>
        <span className="text-[11px] font-semibold tracking-widest text-muted-foreground/55 uppercase">
          {canCancel ? "Optional" : "Waiting for answer"} · {activeQuestion.header}
        </span>
        {prompt.questions.length > 1 ? (
          <span className="flex h-5 items-center rounded-md bg-muted/60 px-1.5 text-[10px] font-medium tabular-nums text-muted-foreground/60">
            {questionIndex + 1}/{prompt.questions.length}
          </span>
        ) : null}
        {isCollapsed ? (
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground/80">
            {activeQuestion.question}
          </span>
        ) : null}
        <ComposerPendingCollapseToggle
          ref={collapseToggleRef}
          className={isCollapsed ? undefined : "ml-auto"}
          isCollapsed={isCollapsed}
          controlsId={optionsId}
          collapseLabel="Hide question"
          expandLabel="Show question"
          onToggle={handleCollapseToggle}
        />
      </div>
      <div
        key={activeQuestion.id}
        id={optionsId}
        ref={optionsRef}
        hidden={isCollapsed}
        className="max-h-[36dvh] overflow-y-auto overscroll-contain sm:max-h-[44dvh]"
      >
        <p className="text-sm text-foreground/90">{activeQuestion.question}</p>
        {activeQuestion.multiSelect ? (
          <p className="mt-1 text-xs text-muted-foreground/65">
            {selectedCount > 0
              ? `${selectedCount} selected — keep picking, then ${
                  progress.isLastQuestion ? "submit" : "continue"
                }.`
              : "Select one or more options."}
          </p>
        ) : null}
        <div
          role={activeQuestion.multiSelect ? "group" : "radiogroup"}
          aria-label={activeQuestion.question}
          className="mt-3 space-y-1.5 pr-0.5"
        >
          {activeQuestion.options.map((option, index) => {
            const isSelected =
              !customAnswerActive && progress.selectedOptionLabels.includes(option.label);
            const shortcutKey = index < 9 ? index + 1 : null;
            const className = cn(
              "group flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none transition-all duration-150 focus-visible:border-primary/40 focus-visible:ring-1 focus-visible:ring-primary/25",
              isSelected
                ? "border-primary/30 bg-primary/8 text-foreground"
                : "border-transparent bg-muted/22 text-foreground/85 hover:border-border/45 hover:bg-muted/34",
              isResponding && "opacity-50 cursor-not-allowed",
              !isResponding && "cursor-pointer",
            );
            const content = (
              <>
                {/* A tick box, only on multi-select: the one thing that tells
                    you at a glance that picking one does not close the list. */}
                {activeQuestion.multiSelect ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors duration-150",
                      isSelected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border/70 bg-background/40 group-hover:border-border",
                    )}
                  >
                    {isSelected ? <CheckIcon className="size-3" /> : null}
                  </span>
                ) : null}
                <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                  <span className="text-sm font-medium">{option.label}</span>
                  {option.description && option.description !== option.label ? (
                    <span className="text-xs text-muted-foreground/50">{option.description}</span>
                  ) : null}
                </div>
                {isSelected && !activeQuestion.multiSelect ? (
                  <CheckIcon className="size-3.5 shrink-0 text-primary" />
                ) : shortcutKey !== null ? (
                  <kbd
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded border border-border/50 text-[11px] font-medium tabular-nums transition-colors duration-150",
                      "bg-background/35 text-muted-foreground/70 group-hover:border-border/70 group-hover:text-muted-foreground",
                    )}
                  >
                    {shortcutKey}
                  </kbd>
                ) : null}
              </>
            );
            return (
              <div
                key={`${activeQuestion.id}:${option.label}`}
                role={activeQuestion.multiSelect ? "checkbox" : "radio"}
                aria-checked={isSelected}
                onKeyDown={(event) => {
                  if (!isResponding && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    event.stopPropagation();
                    handleOptionSelection(activeQuestion.id, option.label);
                  }
                }}
                tabIndex={isResponding ? -1 : 0}
                aria-disabled={isResponding}
                onClick={() => {
                  if (isResponding) return;
                  handleOptionSelection(activeQuestion.id, option.label);
                }}
                className={className}
              >
                {content}
              </div>
            );
          })}
        </div>
        {actions.onCustom && (
          <div className="mt-2">
            <textarea
              aria-label="Custom answer"
              rows={2}
              disabled={isResponding}
              value={progress.customAnswer}
              placeholder={
                activeQuestion.options.length ? "Or write your own answer…" : "Write your answer…"
              }
              className="block w-full resize-y rounded-lg border bg-background/60 px-3 py-2 text-sm outline-none focus:border-primary"
              onChange={(e) => actions.onCustom?.(activeQuestion.id, e.target.value)}
              onKeyDown={(event) => event.stopPropagation()}
            />
            {progress.activeDraft?.savedCustomAnswer && (
              <button
                type="button"
                disabled={isResponding}
                className="text-xs text-primary"
                onClick={() =>
                  actions.onCustom?.(
                    activeQuestion.id,
                    progress.activeDraft?.savedCustomAnswer ?? "",
                  )
                }
              >
                Restore typed answer
              </button>
            )}
          </div>
        )}
      </div>
      {!isCollapsed && actions.onNext && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-3 text-xs">
          <span className="mr-auto text-muted-foreground">
            {progress.answeredQuestionCount} of {prompt.questions.length} answered
          </span>
          {questionIndex > 0 && (
            <button type="button" disabled={isResponding} onClick={actions.onPrevious}>
              Previous
            </button>
          )}
          {canCancel && !progress.isLastQuestion && !progress.canAdvance && (
            <button type="button" disabled={isResponding} onClick={actions.onSkip}>
              Skip question
            </button>
          )}
          {canCancel && !progress.isComplete && progress.answeredQuestionCount > 0 && (
            <button type="button" disabled={isResponding} onClick={actions.onPartial}>
              Send partial answers
            </button>
          )}
          <button
            type="button"
            className="rounded-full bg-primary px-3 py-2 font-medium text-primary-foreground disabled:opacity-50"
            disabled={
              isResponding ||
              (progress.isLastQuestion ? !progress.isComplete : !progress.canAdvance)
            }
            onClick={actions.onNext}
          >
            {isResponding
              ? "Updating…"
              : progress.isLastQuestion
                ? "Submit answers"
                : "Next question"}
          </button>
        </div>
      )}
    </div>
  );
});
