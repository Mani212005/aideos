/**
 * File Description: A stand-in for Google on this machine: the sign-in page, the token and revoke addresses, and the three YouTube services, answering with the samples in backend/testSupport/fixtures/youtube/. It checks PKCE, the client and the return address the way Google does, and can be told to refuse in each way the product has to explain. Error answers copy the shape of Google's real ones.
 * Inputs and outputs: HTTP requests -> Google-shaped answers; `behave` picks the refusal, `asked` lists what was requested.
 * Used by: backend/youtube/signIn.test.ts, and by hand (`npx tsx backend/testSupport/fakeGoogle.ts <port>`; POST /behave?as=<behaviour> switches it).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export type Behaviour = "allow" | "deny" | "one-permission" | "no-channel" | "refuse-refresh" | "daily-limit" | "too-fast" | "services-off";

export const FAKE_CLIENT = { client_id: "123-sample.apps.googleusercontent.com", client_secret: "sample-secret" };
/** The file a Desktop app client downloads as. */
export const FAKE_CLIENT_FILE = JSON.stringify({ installed: { ...FAKE_CLIENT, project_id: "sample", auth_uri: "https://example.com/never-used", token_uri: "https://example.com/never-used", redirect_uris: ["http://localhost"] } });

export interface FakeGoogle {
  origin: string;
  behave: (as: Behaviour) => void;
  asked: Array<{ path: string; query: URLSearchParams; form: URLSearchParams }>;
  /** Refresh tokens Google still accepts. */
  live: Set<string>;
  close: () => Promise<void>;
}

const sample = (name: string) => fs.readFileSync(path.join(__dirname, "./fixtures/youtube", name), "utf8");

// Google's error answer for the YouTube services.
const refusal = (code: number, status: string, message: string, reason: string) => ({ error: { code, message, errors: [{ message, domain: "global", reason }], status } });

/** Starts the stand-in on a free (or the given) port of this machine. */
export async function startFakeGoogle(port = 0): Promise<FakeGoogle> {
  let as: Behaviour = "allow";
  let hasJob = false;
  const asked: FakeGoogle["asked"] = [];
  const codes = new Map<string, URLSearchParams>();
  const live = new Set<string>();
  const access = new Map<string, string>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json", Connection: "close" });
        res.end(typeof body === "string" ? body : JSON.stringify(body));
      };
      if (url.pathname === "/behave") {
        as = url.searchParams.get("as") as Behaviour;
        return json(200, {});
      }
      asked.push({ path: url.pathname, query: url.searchParams, form });

      if (url.pathname === "/o/oauth2/v2/auth") {
        const query = url.searchParams;
        const back = new URL(query.get("redirect_uri") ?? "");
        if (query.get("client_id") !== FAKE_CLIENT.client_id || back.hostname !== "127.0.0.1" || query.get("code_challenge_method") !== "S256") return json(400, { error: "invalid_request" });
        if (as === "deny") back.searchParams.set("error", "access_denied");
        else {
          const code = crypto.randomUUID();
          codes.set(code, query);
          back.searchParams.set("code", code);
        }
        back.searchParams.set("state", query.get("state") ?? "");
        res.writeHead(302, { Location: back.href, Connection: "close" });
        return res.end();
      }

      if (url.pathname === "/revoke") {
        const token = form.get("token") ?? "";
        const known = live.delete(token) || live.delete(access.get(token) ?? "");
        return known ? json(200, {}) : json(400, { error: "invalid_token" });
      }

      if (url.pathname === "/token") {
        if (form.get("client_id") !== FAKE_CLIENT.client_id || form.get("client_secret") !== FAKE_CLIENT.client_secret) return json(401, { error: "invalid_client", error_description: "The OAuth client was not found." });
        const refused = { error: "invalid_grant", error_description: "Token has been expired or revoked." };
        const token = crypto.randomUUID();
        if (form.get("grant_type") === "refresh_token") {
          const refresh = form.get("refresh_token") ?? "";
          if (as === "refuse-refresh") live.delete(refresh);
          if (!live.has(refresh)) return json(400, refused);
          access.set(token, refresh);
          return json(200, { access_token: token, expires_in: 3599, token_type: "Bearer" });
        }
        const query = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const proof = crypto.createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!query || proof !== query.get("code_challenge") || form.get("redirect_uri") !== query.get("redirect_uri")) return json(400, refused);
        const refresh = crypto.randomUUID();
        live.add(refresh);
        access.set(token, refresh);
        const scope = query.get("scope") ?? "";
        return json(200, { access_token: token, refresh_token: refresh, expires_in: 3599, refresh_token_expires_in: 604799, token_type: "Bearer", scope: as === "one-permission" ? scope.split(" ")[0] : scope });
      }

      if (!live.has(access.get((req.headers.authorization ?? "").replace("Bearer ", "")) ?? "")) return json(401, refusal(401, "UNAUTHENTICATED", "Request had invalid authentication credentials.", "authError"));
      if (as === "daily-limit") return json(403, refusal(403, "RESOURCE_EXHAUSTED", "The request cannot be completed because you have exceeded your quota.", "quotaExceeded"));
      if (as === "too-fast") return json(429, refusal(429, "RESOURCE_EXHAUSTED", "Quota exceeded for quota metric 'Queries' and limit 'Queries per minute per user'.", "rateLimitExceeded"));
      if (as === "services-off") return json(403, refusal(403, "PERMISSION_DENIED", "The API has not been used in project 123 before or it is disabled.", "accessNotConfigured"));
      if (url.pathname === "/youtube/v3/channels") return json(200, as === "no-channel" ? { pageInfo: { totalResults: 0 } } : { items: [{ id: "UCsample0000000000000000", snippet: { title: "Sample Channel é" } }] });
      if (url.pathname === "/v2/reports") return json(200, sample(url.searchParams.get("dimensions") ? "retention.json" : "totals.json"));
      if (url.pathname === "/v1/jobs") {
        const jobs = hasJob ? [{ id: "job-1", reportTypeId: "channel_reach_basic_a1" }] : [];
        if (req.method === "POST") hasJob = true;
        return json(200, req.method === "POST" ? {} : { jobs });
      }
      const day = (on: string) => ({ startTime: `${on}T08:00:00Z`, createTime: `${on}T20:00:00Z`, downloadUrl: `${origin}/v1/media/reach-${on}.csv` });
      if (url.pathname === "/v1/jobs/job-1/reports") return json(200, { reports: [day("2026-12-01"), day("2026-12-02")] });
      if (/^\/v1\/media\/reach-[\d-]+\.csv$/.test(url.pathname)) return json(200, sample(path.basename(url.pathname)));
      return json(404, refusal(404, "NOT_FOUND", "Not found.", "notFound"));
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    behave: (next) => {
      as = next;
    },
    asked,
    live,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

if (process.argv[1]?.endsWith("fakeGoogle.ts")) void startFakeGoogle(Number(process.argv[2] ?? 0)).then(({ origin }) => console.log(`Stand-in Google at ${origin}`));
