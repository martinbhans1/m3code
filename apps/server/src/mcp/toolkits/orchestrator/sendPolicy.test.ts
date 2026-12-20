import { expect, it } from "@effect/vitest";
import { composeM3CodeAgentBriefs } from "../../../provider/M3CodeAgentBriefs.ts";
import { EXISTING_THREAD_SEND_POLICY } from "./sendPolicy.ts";
import { CreateThreadTool, SendToThreadTool } from "./tools.ts";

it("honors delegated sends only for existing threads in the orchestrator", () => {
  const brief = (orchestrator: boolean) =>
    composeM3CodeAgentBriefs({ mcpMounted: true, orchestrator });
  for (const text of [brief(true), SendToThreadTool.description]) {
    expect(text).toContain(EXISTING_THREAD_SEND_POLICY);
    expect(text).not.toMatch(
      /never send to (several|more than one)|do not infer approval from an earlier instruction/i,
    );
  }
  expect(brief(false)).not.toContain(EXISTING_THREAD_SEND_POLICY);
  expect(CreateThreadTool.description).toContain("one conversation per approval");
});
