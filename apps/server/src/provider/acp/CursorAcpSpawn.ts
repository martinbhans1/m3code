import type { CursorSettings } from "@t3tools/contracts";
import type { AcpSpawnInput } from "./AcpSessionRuntime.ts";

export function buildCursorAcpSpawnInput(
  cursorSettings: Pick<CursorSettings, "apiEndpoint" | "binaryPath"> | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSpawnInput {
  return {
    command: cursorSettings?.binaryPath || "agent",
    args: [
      ...(cursorSettings?.apiEndpoint ? (["-e", cursorSettings.apiEndpoint] as const) : []),
      // Trust the selected workspace without bypassing command approvals.
      "--trust",
      "acp",
    ],
    cwd,
    ...(environment ? { env: environment } : {}),
  };
}
