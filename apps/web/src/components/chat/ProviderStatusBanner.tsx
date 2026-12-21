import { type ServerProvider } from "@t3tools/contracts";
import { memo, useEffect, useMemo, useState } from "react";
import { InfoIcon, LoaderIcon, LogInIcon, XIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { canSignInFromApp, useProviderSignIn } from "../providerSignIn";

export const ProviderStatusBanner = memo(function ProviderStatusBanner({
  status,
}: {
  status: ServerProvider | null;
}) {
  const dismissalKey = useMemo(
    () =>
      status && status.status !== "ready" && status.status !== "disabled"
        ? [
            status.instanceId,
            status.status,
            status.auth.status,
            status.installed ? "installed" : "missing",
            status.version ?? "",
            status.message ?? "",
          ].join("\u0000")
        : null,
    [status],
  );
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const { isSigningIn, signIn } = useProviderSignIn();

  useEffect(() => {
    if (dismissedKey !== null && dismissedKey !== dismissalKey) {
      setDismissedKey(null);
    }
  }, [dismissalKey, dismissedKey]);

  if (!status || dismissalKey === null || dismissalKey === dismissedKey) {
    return null;
  }

  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const isUnauthenticated = status.status === "error" && status.auth.status === "unauthenticated";
  const title = isUnauthenticated
    ? `${providerName} is unauthenticated`
    : `${providerName} provider status`;
  const canSignInHere = isUnauthenticated && canSignInFromApp(status);
  const signingIn = isSigningIn(status.instanceId);
  const message = isUnauthenticated
    ? canSignInHere
      ? `Sign in again to keep using ${providerName}. Pick the account that belongs to ${providerName} in the browser.`
      : "Open Settings → Providers and choose Sign in to authenticate again."
    : (status.message ??
      (status.status === "error"
        ? `${providerName} provider is unavailable.`
        : `${providerName} provider has limited availability.`));

  return (
    <div className="mx-auto w-fit max-w-[calc(100%-2rem)] pt-3">
      <div
        className={cn(
          "inline-flex items-center gap-3 rounded-xl border px-3.5 py-3 text-card-foreground text-sm",
          status.status === "warning"
            ? "border-warning/32 bg-warning/4 [&_svg]:text-warning"
            : "border-destructive/32 bg-destructive/4 text-destructive-foreground [&_svg]:text-destructive",
        )}
        role="alert"
      >
        <InfoIcon className="size-4 shrink-0" aria-hidden />
        <div className="flex min-w-0 flex-col gap-1">
          <div className="font-medium">{title}</div>
          <Tooltip>
            <TooltipTrigger
              render={<div className="line-clamp-3 text-muted-foreground">{message}</div>}
            />
            <TooltipPopup side="top" className="max-w-96 whitespace-pre-wrap">
              {message}
            </TooltipPopup>
          </Tooltip>
        </div>
        {canSignInHere ? (
          <Button
            size="sm"
            variant="outline"
            className="h-7 shrink-0 px-2 text-xs"
            disabled={signingIn}
            onClick={() =>
              void signIn({ instanceId: status.instanceId, displayName: providerName })
            }
          >
            {signingIn ? (
              <LoaderIcon className="size-3 animate-spin" />
            ) : (
              <LogInIcon className="size-3" />
            )}
            {signingIn ? "Signing in" : `Sign in to ${providerName}`}
          </Button>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Dismiss provider status"
                onClick={() => setDismissedKey(dismissalKey)}
              />
            }
          >
            <XIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">Dismiss until provider status changes</TooltipPopup>
        </Tooltip>
      </div>
    </div>
  );
});
