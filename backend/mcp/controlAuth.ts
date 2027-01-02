/**
 * File Description: Mac-local secret, loopback/non-browser request guard, Claude one-line setup command, and live connection state for the external Studio Control MCP endpoint (/api/mcp/studio). The raw secret lives only in a 0o600 file on this Mac and is never returned over HTTP.
 * Inputs and outputs: incoming HTTP requests and local settings path -> verified bearer auth, shell-safe setup command, and live connected status.
 * Used by: backend/agentRun/mcpRoute.ts, backend/mcp/studioControl.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { environment } from "../env";
import {
  hasProxyForwardingHeaders,
  isLoopbackHostname,
  isLoopbackIp,
  parseHostHeader,
  type StudioGuardRequest,
} from "../studioApiGuard";

/** How long an external client stays marked connected after its last authenticated call. */
const CONTROL_CONNECTED_WINDOW_MS = 15 * 60 * 1000;

/** File name of the Mac-local secret inside the Studio settings folder (plain trimmed key, mode 0o600). */
const SECRET_FILE_NAME = "studio-mcp-key";

/** Minimum length accepted for a stored secret (32 random bytes base64url is 43 chars). */
const MIN_SECRET_LENGTH = 32;

/** Snapshot returned to the local Studio Settings page (never contains the raw secret). */
export interface ControlMcpStatus {
  url: string;
  command: string;
  connected: boolean;
  clientName?: string;
  lastSeenAt?: string;
  requestCount: number;
}

function singleHeader(headers: StudioGuardRequest["headers"], name: string): string | undefined {
  const value = headers[name];
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value) && value.length > 0) return value[0]?.trim() || undefined;
  return undefined;
}

/** Resolves the folder where local Studio settings live (respects AIDEOS_SETTINGS_DIR and HOME). */
function resolveControlSecretPath(env: NodeJS.ProcessEnv = environment): string {
  const settingsDir = path.resolve(env.AIDEOS_SETTINGS_DIR || path.join(os.homedir(), ".aideos", "settings"));
  return path.join(settingsDir, SECRET_FILE_NAME);
}

/**
 * True when a header carries browser Origin or fetch-site/dest metadata (a web page must never call /api/mcp/studio).
 * Note: Node's undici fetch() sends bare `sec-fetch-mode: cors` without Origin, Sec-Fetch-Site, or Sec-Fetch-Dest,
 * while every browser POST sends Origin and modern browsers send Sec-Fetch-Site and Sec-Fetch-Dest.
 */
function hasBrowserRequestHeaders(req: StudioGuardRequest): boolean {
  return Boolean(
    req.headers.origin !== undefined ||
      singleHeader(req.headers, "sec-fetch-site") ||
      singleHeader(req.headers, "sec-fetch-dest"),
  );
}

/**
 * True only for a non-browser local process connecting directly over loopback to a loopback Host header.
 * Refuses LAN/network peers, reverse proxies, DNS rebinding hosts, and any browser page (even same-origin).
 */
export function isControlClientRequest(req: StudioGuardRequest): boolean {
  if (hasBrowserRequestHeaders(req)) return false;
  if (hasProxyForwardingHeaders(req)) return false;
  if (!isLoopbackIp(req.socket?.remoteAddress)) return false;
  const hostHeader = singleHeader(req.headers, "host");
  if (hostHeader) {
    const parsed = parseHostHeader(hostHeader, "http:");
    if (!parsed || !isLoopbackHostname(parsed.hostname)) return false;
  }
  return true;
}

/** Extracts the bearer token from an Authorization header, or null when missing or malformed. */
function parseBearerToken(authorization: string | string[] | undefined): string | null {
  const raw = Array.isArray(authorization) ? authorization[0] : authorization;
  if (typeof raw !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match ? match[1] : null;
}

/** Constant-time check comparing a request's Authorization header against the Mac-local secret. */
export function hasValidControlSecret(authorization: string | string[] | undefined, expectedSecret: string): boolean {
  const token = parseBearerToken(authorization);
  if (!token || !expectedSecret) return false;
  const actualHash = crypto.createHash("sha256").update(token, "utf8").digest();
  const expectedHash = crypto.createHash("sha256").update(expectedSecret, "utf8").digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

// Formats the key file path cleanly for a shell command (uses ~ when inside HOME, single-quotes otherwise).
function shellKeyPath(filePath: string): string {
  const home = os.homedir();
  const defaultPath = path.join(home, ".aideos", "settings", SECRET_FILE_NAME);
  if (path.resolve(filePath) === path.resolve(defaultPath)) {
    return `~/.aideos/settings/${SECRET_FILE_NAME}`;
  }
  return `'${filePath.replace(/'/g, "'\\''")}'`;
}

/**
 * Builds the one-line Claude Code command to add this local Studio MCP server.
 * Reads the 0o600 key file in the owner's own Terminal so the raw secret never crosses HTTP.
 */
function claudeAddCommand(endpointUrl: string, keyFilePath: string): string {
  return `claude mcp add --scope user --transport http aideos ${endpointUrl} --header "Authorization: Bearer $(cat ${shellKeyPath(keyFilePath)})"`;
}

/** Resolves the loopback /api/mcp/studio URL from the incoming request Host or known Studio MCP URL. */
export function resolveControlEndpointUrl(req: IncomingMessage, fallbackMcpUrl: string | null): string {
  const hostHeader = singleHeader(req.headers, "host");
  const parsedHost = parseHostHeader(hostHeader, "http:");
  if (parsedHost && isLoopbackHostname(parsedHost.hostname)) {
    const port = parsedHost.port ? `:${parsedHost.port}` : "";
    return `http://${parsedHost.hostname}${port}/api/mcp/studio`;
  }
  if (fallbackMcpUrl) {
    try {
      const parsed = new URL(fallbackMcpUrl);
      const port = parsed.port ? `:${parsed.port}` : "";
      return `http://${parsed.hostname}${port}/api/mcp/studio`;
    } catch {
      // Fall through to default local Studio address.
    }
  }
  return "http://127.0.0.1:3001/api/mcp/studio";
}

function parseStoredSecret(raw: string, filePath: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= MIN_SECRET_LENGTH && !/\s/.test(trimmed)) return trimmed;
  throw new Error(`Invalid Studio MCP key file at ${filePath}. Remove it and reload Settings to generate a new key.`);
}

/** Reads or exclusively creates the Mac-local secret (0o600) and tracks external client activity. */
export class ControlAuthStore {
  private readonly filePath: string;
  private cachedSecret: string | null = null;
  private lastSeenMs: number | null = null;
  private clientName: string | undefined;
  private requestCount = 0;

  constructor(filePath: string = resolveControlSecretPath()) {
    this.filePath = filePath;
  }

  /** Returns the stable Mac-local secret, creating it exclusively (0o600) only when missing. */
  getOrCreateSecret(): string {
    if (this.cachedSecret) return this.cachedSecret;
    try {
      const secret = parseStoredSecret(fs.readFileSync(this.filePath, "utf8"), this.filePath);
      this.cachedSecret = secret;
      return secret;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    const secret = crypto.randomBytes(32).toString("base64url");
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    try {
      // Exclusive create avoids racing two Studio instances into minting different keys.
      fs.writeFileSync(this.filePath, `${secret}\n`, { flag: "wx", mode: 0o600 });
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // Best-effort permission tightening on platforms that ignore chmod.
      }
      this.cachedSecret = secret;
      return secret;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        const existing = parseStoredSecret(fs.readFileSync(this.filePath, "utf8"), this.filePath);
        this.cachedSecret = existing;
        return existing;
      }
      throw error;
    }
  }

  /** Records one authenticated external MCP request (and client name when announced in initialize). */
  recordRequest(clientName?: string, nowMs: number = Date.now()): void {
    this.lastSeenMs = nowMs;
    this.requestCount += 1;
    const clean = typeof clientName === "string" ? clientName.trim().slice(0, 80) : "";
    if (clean) this.clientName = clean;
  }

  /** Returns the setup command (reading the local key file on paste, never exposing the secret) and live status. */
  status(endpointUrl: string, nowMs: number = Date.now()): ControlMcpStatus {
    // Ensure the 0o600 key file exists on disk so pasting the command works immediately.
    this.getOrCreateSecret();
    const connected = this.lastSeenMs !== null && nowMs - this.lastSeenMs <= CONTROL_CONNECTED_WINDOW_MS;
    return {
      url: endpointUrl,
      command: claudeAddCommand(endpointUrl, this.filePath),
      connected,
      ...(this.clientName ? { clientName: this.clientName } : {}),
      ...(this.lastSeenMs !== null ? { lastSeenAt: new Date(this.lastSeenMs).toISOString() } : {}),
      requestCount: this.requestCount,
    };
  }
}

let sharedControlAuth: ControlAuthStore | null = null;

/** Shared Mac-local auth and connection state for the running Studio server. */
export function studioControlAuth(): ControlAuthStore {
  sharedControlAuth ??= new ControlAuthStore(resolveControlSecretPath());
  return sharedControlAuth;
}
