import { describe, it, expect, vi, afterEach } from "@effect/vitest";
import { VoiceGate, summary, voiceCheck, voicePrefix } from "./policy.ts";
import { conversation, session } from "./realtime.ts";

function harness() {
  const gate = new VoiceGate();
  const send = vi.fn(),
    relay = vi.fn(),
    close = vi.fn();
  const chat = conversation(gate, send, relay, () => "Two running.", close);
  return { ...chat, gate, send, relay, close };
}
afterEach(() => {
  vi.restoreAllMocks();
});
describe("hands-free voice", () => {
  it("enables semantic interruption and never accepts a model-written prompt", () => {
    expect(session.audio.input.turn_detection).toMatchObject({
      type: "semantic_vad",
      interrupt_response: true,
    });
    expect(session.tools.find((t) => t.name === "send_to_orchestrator")?.parameters).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });
  it("acks before transcription and binds late words to the original item exactly once", () => {
    const { event, send, relay } = harness();
    event({ type: "input_audio_buffer.committed", item_id: "a" });
    event({ type: "response.created", response: { id: "r", status: "in_progress" } });
    event({ type: "input_audio_buffer.committed", item_id: "b" });
    event({
      type: "response.function_call_arguments.done",
      name: "send_to_orchestrator",
      response_id: "r",
      call_id: "t",
    });
    expect(send).toHaveBeenCalledOnce();
    expect(relay).not.toHaveBeenCalled();
    const type = "conversation.item.input_audio_transcription.completed";
    event({ type, item_id: "b", transcript: "other" });
    const transcript = " Um, I think... check that one. ";
    event({ type, item_id: "a", transcript });
    event({ type, item_id: "a", transcript });
    expect(relay).toHaveBeenCalledExactlyOnceWith(transcript, undefined);
  });
  it("reads only validated brief summaries", () => {
    expect(summary('private log\n{"spoken_summary":"The fix is ready."}')?.speech).toBe(
      "The fix is ready.",
    );
    for (const text of [
      "src/main.ts",
      "foo_bar",
      "getStatus",
      "One. Two. Three. Four.",
      "index.js",
    ]) {
      expect(summary(JSON.stringify({ spoken_summary: text }))).toBeUndefined();
    }
    expect(summary("raw stack")).toBeUndefined();
    expect(summary('{"spoken_summary":"index.js"}', true)?.speech).toBe("index.js");
  });
  it("waits for quiet and does not arm interrupted prompts", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1);
    const { gate, event, send, update, tick } = harness();
    gate.check("stop_thread", {});
    update({ speech: "Stop the task?", proposal: gate.pending!.id });
    event({ type: "input_audio_buffer.speech_started" });
    clock.mockReturnValue(5000);
    tick();
    expect(send).not.toHaveBeenCalled();
    event({ type: "input_audio_buffer.speech_stopped" });
    tick();
    expect(send).not.toHaveBeenCalled();
    clock.mockReturnValue(6000);
    tick();
    expect(send).toHaveBeenCalledOnce();
    event({ type: "output_audio_buffer.started" });
    event({ type: "input_audio_buffer.speech_started" });
    event({ type: "output_audio_buffer.stopped" });
    expect(gate.pending?.heard).toBe(0);
  });
  const tool = "respond_to_approval",
    input = { requestId: "a", decision: "accept" };
  it("binds approval to the heard action and consumes it once", () => {
    const gate = new VoiceGate();
    expect(gate.check(tool, input)).toBeTruthy();
    const id = gate.pending!.id;
    gate.pending!.heard = performance.now();
    expect(gate.answer("Yes, go ahead.", id)).toBe("yes");
    expect(gate.check(tool, input)).toBeUndefined();
    expect(gate.check(tool, input)).toBeTruthy();
  });
  it("permits explicit rejection of the same request", () => {
    const gate = new VoiceGate();
    gate.check(tool, input);
    gate.pending!.heard = performance.now();
    gate.answer("No, stop that", gate.pending!.id);
    expect(gate.check(tool, { ...input, decision: "decline" })).toBeUndefined();
  });
  it("refuses stale, ambiguous, unrelated, blanket and disconnected approvals", () => {
    const gate = new VoiceGate();
    for (const [words, age, match] of [
      ["yes", 61000, true],
      ["yes", 0, false],
      ["yes but wait", 0, true],
    ] as const) {
      gate.check(tool, input);
      gate.pending!.heard = performance.now() - age;
      expect(gate.answer(words, match ? gate.pending!.id : "other")).toBeUndefined();
    }
    expect(gate.check(tool, { ...input, decision: "acceptForSession" })).toBeTruthy();
    expect(voiceCheck(voicePrefix + "closed", tool, input)).toBeTruthy();
    expect(voiceCheck("normal", tool, input)).toBeUndefined();
  });
  it("uses cached status and hangs up without a work turn", () => {
    const { event, send, close, relay } = harness();
    event({ type: "response.function_call_arguments.done", call_id: "a", name: "get_status" });
    expect(JSON.stringify(send.mock.calls)).toContain("Two running.");
    event({ type: "response.function_call_arguments.done", call_id: "b", name: "end_call" });
    expect(close).toHaveBeenCalledOnce();
    expect(relay).not.toHaveBeenCalled();
  });
});
