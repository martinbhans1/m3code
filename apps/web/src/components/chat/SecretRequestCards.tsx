import {
  derivePendingSecretRequests,
  type PendingSecretRequest,
  SECRET_REQUEST_DEFAULT_PLACEHOLDER,
  SECRET_REQUEST_PRIVACY_NOTE,
  secretRequestAnswerInput,
  secretRequestFailureMessage,
} from "@t3tools/client-runtime";
import type {
  EnvironmentId,
  OrchestrationLatestTurn,
  OrchestrationThreadActivity,
  ThreadId,
} from "@t3tools/contracts";
import { EyeIcon, EyeOffIcon, KeyRoundIcon } from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { readEnvironmentApi } from "../../environmentApi";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";

interface SecretRequestCardProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: PendingSecretRequest;
}

/**
 * One agent's request for a secret. The value lives only in this component's
 * state until it is sent over its own RPC, which writes it to a private file
 * for the agent; it never goes through the composer, the transcript or the
 * event log.
 */
const SecretRequestCard = memo(function SecretRequestCard({
  environmentId,
  threadId,
  request,
}: SecretRequestCardProps) {
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState<"save" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const saveInput = secretRequestAnswerInput(threadId, request, { type: "save", secret: value });

  const send = async (kind: "save" | "decline") => {
    const input =
      kind === "save"
        ? saveInput
        : secretRequestAnswerInput(threadId, request, { type: "decline" });
    const api = readEnvironmentApi(environmentId);
    if (!input || !api || busy) return;
    setBusy(kind);
    setError(null);
    try {
      await api.secretRequests.answer(input);
      // The card disappears once the server records the answer; drop the
      // value now rather than holding it until then.
      setValue("");
    } catch (failure) {
      setError(secretRequestFailureMessage(failure));
      setBusy(null);
    }
  };

  // Switching the field between password and text resets the caret, so the
  // toggle renders the switch at once and puts the caret back where it was.
  const toggleReveal = () => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? null;
    const end = input?.selectionEnd ?? null;
    flushSync(() => setRevealed((current) => !current));
    if (!input || start === null || end === null) return;
    // Chromium moves the caret to the start after a focused input changes type
    // unless the new type is laid out before the selection is restored.
    input.getBoundingClientRect();
    input.setSelectionRange(start, end);
  };

  return (
    <form
      className="rounded-xl border border-border bg-card/95 px-3 py-2.5 text-xs shadow-sm"
      aria-label={`Secret requested: ${request.label}`}
      onSubmit={(event) => {
        event.preventDefault();
        void send("save");
      }}
    >
      <div className="flex items-start gap-2">
        <KeyRoundIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground text-sm">{request.label}</p>
          <p className="mt-0.5 break-words text-muted-foreground">{request.reason}</p>
        </div>
      </div>
      <InputGroup className="mt-2">
        <InputGroupInput
          ref={inputRef}
          nativeInput
          type={revealed ? "text" : "password"}
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
          placeholder={request.placeholder ?? SECRET_REQUEST_DEFAULT_PLACEHOLDER}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          // Keeps password managers and browser autofill from storing it.
          data-1p-ignore
          data-lpignore="true"
          aria-label={request.label}
          disabled={busy !== null}
        />
        <InputGroupAddon align="inline-end">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={revealed ? "Hide secret" : "Show secret"}
            aria-pressed={revealed}
            // Keep focus (and the caret) in the field while toggling.
            onMouseDown={(event) => event.preventDefault()}
            onClick={toggleReveal}
          >
            {revealed ? <EyeOffIcon /> : <EyeIcon />}
          </Button>
        </InputGroupAddon>
      </InputGroup>
      <p className="mt-1.5 text-muted-foreground">{SECRET_REQUEST_PRIVACY_NOTE}</p>
      {error ? (
        <p role="alert" className="mt-1.5 text-destructive">
          {error}
        </p>
      ) : null}
      <div className="mt-2 flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy !== null}
          onClick={() => void send("decline")}
        >
          {busy === "decline" ? "Declining..." : "Decline"}
        </Button>
        <Button type="submit" size="sm" disabled={busy !== null || saveInput === null}>
          {busy === "save" ? "Saving..." : "Save"}
        </Button>
      </div>
    </form>
  );
});

interface SecretRequestCardsProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  readonly latestTurn: OrchestrationLatestTurn | null;
}

/** Every secret card still waiting on the user in this conversation, above the composer. */
export const SecretRequestCards = memo(function SecretRequestCards({
  environmentId,
  threadId,
  activities,
  latestTurn,
}: SecretRequestCardsProps) {
  const pending = useMemo(
    () => derivePendingSecretRequests(activities, latestTurn),
    [activities, latestTurn],
  );
  if (pending.length === 0) return null;
  return (
    <div className="mb-2 space-y-2">
      {pending.map((request) => (
        <SecretRequestCard
          key={request.secretRequestId}
          environmentId={environmentId}
          threadId={threadId}
          request={request}
        />
      ))}
    </div>
  );
});
