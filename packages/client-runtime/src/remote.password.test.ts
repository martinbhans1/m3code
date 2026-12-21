import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import {
  bootstrapRemotePasswordSession,
  isRemoteCredentialRejected,
  remoteHttpClientLayer,
  RemoteEnvironmentAuthInvalidJsonError,
} from "./remote.ts";

const sessionState = () =>
  Response.json({
    authenticated: false,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session_3773",
    },
  });
const passwordResult = {
  authenticated: true,
  scopes: ["orchestration:read"],
  sessionMethod: "browser-session-cookie",
  expiresAt: "2027-01-01T00:00:00.000Z",
};

function fixture(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const responses = [sessionState(), response];
  const fetchFn: typeof fetch = (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    return next ? Promise.resolve(next) : Promise.reject(new Error("Unexpected request"));
  };
  return { calls, provide: Effect.provide(remoteHttpClientLayer(fetchFn)) };
}

describe("native password sign-in", () => {
  it.effect("uses the advertised session cookie as a reusable credential", () =>
    Effect.gen(function* () {
      const test = fixture(
        Response.json(passwordResult, {
          headers: {
            "set-cookie": "t3_session_3773=native-session; Path=/; HttpOnly; SameSite=Lax",
          },
        }),
      );
      const result = yield* bootstrapRemotePasswordSession({
        httpBaseUrl: "https://desktop.example/",
        password: " remote password ",
      }).pipe(test.provide);
      expect(result.sessionToken).toBe("native-session");
      expect(DateTime.toDate(result.expiresAt).toISOString()).toBe(passwordResult.expiresAt);
      expect(test.calls.map((call) => call.url)).toEqual([
        "https://desktop.example/api/auth/session",
        "https://desktop.example/api/auth/password-session",
      ]);
      expect(test.calls[1]?.init.method).toBe("POST");
      const body = test.calls[1]?.init.body;
      const text = typeof body === "string" ? body : new TextDecoder().decode(body as Uint8Array);
      expect(text).toBe('{"password":"remote password"}');
      expect(test.calls.every((call) => !call.url.includes("password="))).toBe(true);
    }),
  );

  it.effect("rejects a successful response without the advertised session cookie", () =>
    Effect.gen(function* () {
      const test = fixture(
        Response.json(passwordResult, {
          headers: { "set-cookie": "unrelated=not-a-session; Path=/" },
        }),
      );
      const error = yield* bootstrapRemotePasswordSession({
        httpBaseUrl: "https://desktop.example/",
        password: "secret",
      }).pipe(test.provide, Effect.flip);
      expect(error).toBeInstanceOf(RemoteEnvironmentAuthInvalidJsonError);
    }),
  );

  it.effect("preserves incorrect-password errors without retrying", () =>
    Effect.gen(function* () {
      const test = fixture(
        Response.json(
          {
            _tag: "EnvironmentAuthInvalidError",
            code: "auth_invalid",
            reason: "invalid_credential",
            traceId: "test",
          },
          { status: 401 },
        ),
      );
      const error = yield* bootstrapRemotePasswordSession({
        httpBaseUrl: "https://desktop.example/",
        password: "wrong",
      }).pipe(test.provide, Effect.flip);
      expect(isRemoteCredentialRejected(error)).toBe(true);
      expect(test.calls).toHaveLength(2);
    }),
  );
});
