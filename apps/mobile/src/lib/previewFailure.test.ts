import { describe, expect, it } from "vite-plus/test";
import { latestPreviewFailure } from "./previewFailure";

describe("Preview startup errors", () => {
  const failure = {
    timestamp: 10,
    code: "JSRuntimeError",
    message: "ErrorRecovery fatal exception: Fatal error: Time: 10\nDescription: missing module",
  };
  it("selects the newest fatal exception even with unordered logs and newer debug events", () => {
    expect(
      latestPreviewFailure(
        [
          failure,
          { ...failure, timestamp: 5 },
          { ...failure, timestamp: 15, message: "Unable to send state machine context" },
          { ...failure, timestamp: 20, code: "UpdateFailedToLoad" },
        ],
        0,
      ),
    ).toEqual(failure);
  });
  it("only interrupts startup again for a new crash", () => {
    expect(latestPreviewFailure([failure], 10)).toBeUndefined();
    expect(latestPreviewFailure([failure], 9)).toEqual(failure);
  });
});
