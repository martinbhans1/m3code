import type {
  ApprovalRequestId,
  ProviderApprovalDecision,
  ScopedThreadRef,
  TurnId,
} from "@t3tools/contracts";
import { useMemo, useState } from "react";
import { readEnvironmentApi } from "~/environmentApi";
import { newCommandId } from "~/lib/utils";
import { derivePendingApprovals } from "~/session-logic";
import type { Thread } from "~/types";
import { Button } from "../ui/button";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";

type Action =
  | { type: "thread.turn.interrupt"; turnId?: TurnId }
  | {
      type: "thread.approval.respond";
      requestId: ApprovalRequestId;
      decision: ProviderApprovalDecision;
    };

function useAgentCommand({ environmentId, threadId }: ScopedThreadRef) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function dispatch(action: Action) {
    setPending(true);
    setError(null);
    try {
      const api = readEnvironmentApi(environmentId);
      if (!api) throw new Error("This environment is not connected.");
      await api.orchestration.dispatchCommand({
        ...action,
        threadId,
        commandId: newCommandId(),
        createdAt: new Date().toISOString(),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not reach this agent.");
    } finally {
      setPending(false);
    }
  }
  return { pending, error, dispatch };
}

export function StopAgentButton({
  threadRef,
  title,
  turnId,
}: {
  threadRef: ScopedThreadRef;
  title: string;
  turnId: TurnId | undefined;
}) {
  const { pending, error, dispatch } = useAgentCommand(threadRef);
  return (
    <div className="flex max-w-40 flex-col items-end gap-1">
      <Button
        variant="outline"
        size="xs"
        aria-label={`Stop turn in ${title}`}
        disabled={pending}
        onClick={() =>
          void dispatch({ type: "thread.turn.interrupt", ...(turnId ? { turnId } : {}) })
        }
      >
        {pending ? "Stopping" : "Stop"}
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function AgentApprovals({ thread }: { thread: Thread }) {
  const approvals = useMemo(() => derivePendingApprovals(thread.activities), [thread.activities]);
  const approval = approvals[0];
  if (!approval) return null;
  return (
    <Approval
      key={approval.requestId}
      threadRef={{ environmentId: thread.environmentId, threadId: thread.id }}
      approval={approval}
      count={approvals.length}
    />
  );
}

function Approval({
  threadRef,
  approval,
  count,
}: {
  threadRef: ScopedThreadRef;
  approval: ReturnType<typeof derivePendingApprovals>[number];
  count: number;
}) {
  const { pending, error, dispatch } = useAgentCommand(threadRef);
  return (
    <div className="space-y-2 rounded-md border border-warning/40 p-2 text-xs">
      <p className="font-medium">
        Review {approval.requestKind} request {count > 1 ? `(1 of ${count})` : null}
      </p>
      {approval.detail ? (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all">
          {approval.detail}
        </pre>
      ) : null}
      <div className="flex flex-wrap justify-end gap-1">
        <ComposerPendingApprovalActions
          requestId={approval.requestId}
          isResponding={pending}
          onRespondToApproval={(requestId, decision) =>
            dispatch({ type: "thread.approval.respond", requestId, decision })
          }
        />
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
