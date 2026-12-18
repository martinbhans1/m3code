// Only count payloads while the diagnostics panel is sampling. Never retain content.
type Listener = (direction: "sent" | "received", bytes: number) => void;
const listeners = new Set<Listener>();
export function watchSocketTraffic(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function record(direction: "sent" | "received", data: unknown) {
  if (!listeners.size) return;
  const bytes =
    typeof data === "string"
      ? new Blob([data]).size
      : data instanceof ArrayBuffer || ArrayBuffer.isView(data)
        ? data.byteLength
        : typeof Blob !== "undefined" && data instanceof Blob
          ? data.size
          : 0;
  for (const listener of listeners) listener(direction, bytes);
}
export function trackSocket(socket: WebSocket) {
  if (typeof document === "undefined" || typeof socket.send !== "function") return;
  socket.addEventListener("message", (event) => record("received", event.data));
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    send(data);
    record("sent", data);
  };
}
