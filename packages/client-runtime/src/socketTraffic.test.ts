import { it, vi, expect } from "vite-plus/test";
import { trackSocket, watchSocketTraffic } from "./socketTraffic.ts";
it("tracks UTF-8 and binary sizes while subscribed without changing socket delivery", () => {
  vi.stubGlobal("document", {});
  const listener = vi.fn();
  const stop = watchSocketTraffic(listener);
  try {
    const send = vi.fn();
    const socket = Object.assign(new EventTarget(), { send });
    trackSocket(socket as unknown as WebSocket);
    socket.send("a\u00e5");
    socket.dispatchEvent(new MessageEvent("message", { data: new Uint8Array(4) }));
    stop();
    socket.send("again");
    expect(send.mock.calls).toEqual([["a\u00e5"], ["again"]]);
    expect(listener.mock.calls).toEqual([
      ["sent", 3],
      ["received", 4],
    ]);
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});
