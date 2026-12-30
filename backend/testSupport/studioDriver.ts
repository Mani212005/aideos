/**
 * File Description: A small headless-Chrome driver for studio journeys, over the DevTools protocol with no extra dependency: it starts the editor dev server on a throwaway videos folder, opens the studio like a user would, and offers real keyboard, click, screenshot and wait calls while collecting every uncaught error and console.error.
 * Inputs and outputs: a videos directory and a Chrome binary -> a connected Studio page that journeys drive; stop() kills Chrome, the dev server and removes the temp profile.
 * Used by: scripts/smoke_studio.ts and backend/journeys/j3_studio_edit.journey.ts (AI edit apply, new project, script save, reload, script input gating).
 */

import { environment } from "../env";
import { REPO_ROOT as repositoryRoot } from "../paths";

import { spawn, type ChildProcess } from "node:child_process";
import { spawnSyncBounded } from "../proc";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freePort } from "../freePort";
import { findChromeBinary, headlessChromeArgs } from "../scene/chromeBinary";

const ROOT = repositoryRoot;
const EDITOR_DIR = path.join(ROOT, "editor");
/** The longest one local HTTP request may take (ms); the servers are on this machine, so a stall means the process is wedged. */
const LOCAL_REQUEST_MS = 5000;

/** Polls a URL until it answers or the deadline passes. */
export async function waitForHttp(
  url: string,
  timeoutMs: number,
  abortIf?: () => string | undefined,
  onSleep?: (wake: () => void) => void,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const aborted = abortIf?.();
    if (aborted) throw new Error(aborted);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(LOCAL_REQUEST_MS) })).ok) return;
    } catch {
      // Not up yet.
    }
    const abortedAfter = abortIf?.();
    if (abortedAfter) throw new Error(abortedAfter);
    const delay = Math.min(250, Math.max(0, deadline - Date.now()));
    if (delay <= 0) break;
    await new Promise<void>((r) => {
      const timer = setTimeout(r, delay);
      onSleep?.(() => {
        clearTimeout(timer);
        r();
      });
    });
  }
  const aborted = abortIf?.();
  if (aborted) throw new Error(aborted);
  throw new Error(`nothing answered at ${url} within ${timeoutMs}ms`);
}

/** A running editor dev server. */
export interface DevServer {
  url: string;
  /** Port the test server bound to (never 3001 unless explicitly requested). */
  port: number;
  /** Everything the server printed, for error scanning. */
  log: () => string;
  stop: () => void;
}

/** Starts the editor on a free port (or a specific free port when restarting a test server), keeping the Vite root independent of the launch directory. */
export async function startEditor(videosDir?: string, cwd = EDITOR_DIR, fixedPort?: number): Promise<DevServer> {
  if (!fs.existsSync(path.join(EDITOR_DIR, "node_modules"))) {
    spawnSyncBounded("npm", ["--prefix", EDITOR_DIR, "ci"], { stdio: "inherit" });
  }
  const port = fixedPort ?? (await freePort());
  const url = `http://127.0.0.1:${port}/`;
  const vite = path.join(EDITOR_DIR, "node_modules/vite/bin/vite.js");
  const child: ChildProcess = spawn("node", [vite, EDITOR_DIR, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    // See voiceOfChoiceChildEnv: a test that preloads .ts files into this server would deadlock esbuild's worker thread.
    env: { ...environment, ESBUILD_WORKER_THREADS: "0", ...(videosDir ? { AIDEOS_VIDEOS_DIR: videosDir } : {}) },
  });
  let log = "";
  child.stdout?.on("data", (d) => (log += d));
  child.stderr?.on("data", (d) => (log += d));
  let exitReason: string | undefined;
  let wakeSleep: (() => void) | undefined;
  const onExit = (code: number | null, signal: string | null) => {
    exitReason = `dev server exited with code ${code ?? signal ?? "unknown"} before answering`;
    wakeSleep?.();
  };
  const onError = (err: Error) => {
    exitReason = `dev server failed to start: ${err.message}`;
    wakeSleep?.();
  };
  child.once("exit", onExit);
  child.once("error", onError);
  // Stop the server and its child processes together.
  const stop = () => {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
  };
  try {
    await waitForHttp(
      url,
      180000,
      () => {
        if (exitReason) return exitReason;
        if (child.exitCode !== null) {
          return `dev server exited with code ${child.exitCode} before answering`;
        }
        return undefined;
      },
      (wake) => {
        wakeSleep = wake;
      },
    );
  } catch (err) {
    stop();
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${msg}${log ? `\nServer log:\n${log}` : ""}`, { cause: err });
  } finally {
    child.off("exit", onExit);
    child.off("error", onError);
  }
  return {
    url,
    port,
    log: () => log,
    stop,
  };
}

/** What a DevTools command or event carries; only the fields the driver reads are named. */
interface CdpResult {
  data?: string;
  exceptionDetails?: { text?: string; exception?: { description?: string } };
  result?: { value?: unknown };
}
interface CdpMessage {
  id?: number;
  result?: CdpResult;
  method?: string;
  params?: {
    type?: string;
    args?: Array<{ value?: unknown; description?: string }>;
    exceptionDetails?: CdpResult["exceptionDetails"];
    requestId?: string;
    request?: { url: string; method: string; postData?: string };
    responseStatusCode?: number;
  };
}

/** Handle returned by `StudioPage.holdResponse` to observe and release a paused HTTP response. */
export interface HeldResponse {
  /** Resolves as soon as a matching response has been paused after the server answered. */
  waitUntilPaused: (timeoutMs?: number) => Promise<void>;
  /** Releases the paused response (and lets any later matches through unchanged). */
  release: () => void;
}

/** A request the page made that a journey answers itself instead of letting it reach the server. */
export interface InterceptedRequest {
  url: string;
  method: string;
  /** The request body, when it had one. */
  body?: string;
}

/** What a journey answers an intercepted request with (JSON body). */
export interface FakeResponse {
  status?: number;
  json: unknown;
}

/**
 * The Chrome a Studio journey drives. Without one the journey is skipped (null), except where AIDEOS_SMOKE_REQUIRED=1 (CI):
 * there a missing Chrome is a failure that names what needed it.
 */
export function chromeForJourney(what: string): string | null {
  const chrome = findChromeBinary();
  if (!chrome && process.env.AIDEOS_SMOKE_REQUIRED === "1") throw new Error(`Chrome required for ${what}`);
  return chrome;
}

/** One page of headless Chrome, driven like a user: keys, clicks, screenshots, waits. */
export class StudioPage {
  /** Uncaught exceptions and console.error lines seen since the page opened. */
  readonly errors: string[] = [];
  private nextId = 1;
  private readonly pending = new Map<number, { answered: (result: CdpResult) => void; failed: (error: Error) => void }>();
  private closed = false;
  /** Answers for intercepted requests, tried in order; a request no rule matches continues to the real server. */
  private readonly interceptRules: Array<{ method: string; urlPath: string; respond: (req: InterceptedRequest) => FakeResponse }> = [];
  /** Requests a journey holds back until it releases them; a released rule lets later matches straight through. */
  private readonly holdRules: Array<{ method: string; urlPath: string; released: boolean; paused: string[] }> = [];
  /** Responses a journey holds back after the server has answered; a released rule lets later matches straight through. */
  private readonly holdResponseRules: Array<{ method: string; urlPath: string; released: boolean; paused: string[]; waiters: Array<() => void> }> = [];

  /** Wraps an open DevTools socket and starts collecting errors. */
  private constructor(
    private readonly ws: WebSocket,
    private readonly browser: ChildProcess,
    private readonly profile: string,
    private readonly debugPort: number,
    private readonly targetId: string | null,
    private readonly ownsBrowser: boolean,
  ) {
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as CdpMessage;
      if (msg.id !== undefined) {
        this.pending.get(msg.id)?.answered(msg.result ?? {});
        this.pending.delete(msg.id);
      } else if (msg.method === "Fetch.requestPaused" && msg.params?.requestId && msg.params.request) {
        this.answerPausedRequest(msg.params.requestId, msg.params.request, msg.params.responseStatusCode);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params?.exceptionDetails;
        this.errors.push(`uncaught: ${d?.exception?.description ?? d?.text ?? "unknown exception"}`.split("\n")[0]);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const text = (msg.params.args ?? []).map((a) => String(a.value ?? a.description ?? "")).join(" ");
        this.errors.push(`console.error: ${text}`.split("\n")[0]);
      }
    };
  }

  /** Launches Chrome headless at a fixed 1440x900 window and connects to its first page. */
  static async open(chrome: string): Promise<StudioPage> {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-smoke-"));
    let browser: ChildProcess | undefined;
    let ws: WebSocket | undefined;
    try {
      const debugPort = await freePort();
      browser = spawn(
        chrome,
        headlessChromeArgs([
          "--disable-gpu",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-extensions",
          "--window-size=1440,900",
          // A CI runner is a disposable container: Chrome's sandbox needs privileges it does not grant.
          ...(environment.CI === "true" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
          `--user-data-dir=${profile}`,
          `--remote-debugging-port=${debugPort}`,
          "about:blank",
        ]),
        // Its own process group, so closing can kill Chrome's helper processes along with it.
        { stdio: "ignore", detached: true },
      );
      await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 30000);
      const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(LOCAL_REQUEST_MS) })).json()) as Array<{ id: string; type: string; webSocketDebuggerUrl: string }>;
      const page = targets.find((t) => t.type === "page");
      if (!page) throw new Error("headless Chrome exposed no page target");
      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise<void>((resolve, reject) => {
        ws!.onopen = () => resolve();
        ws!.onerror = () => reject(new Error("could not connect to headless Chrome"));
      });
      const studio = new StudioPage(ws, browser, profile, debugPort, page.id, true);
      await studio.send("Runtime.enable");
      await studio.send("Page.enable");
      return studio;
    } catch (err) {
      if (ws) {
        try {
          ws.close();
        } catch (closeError) {
          console.warn("Could not close the Chrome debugger after startup failed", closeError);
        }
      }
      if (browser) {
        try {
          process.kill(-browser.pid!, "SIGKILL");
        } catch {
          browser.kill("SIGKILL");
        }
      }
      try {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (cleanupError) {
        console.warn("Could not remove the temporary Chrome profile", profile, cleanupError);
      }
      throw err;
    }
  }

  /** Sends one DevTools command and waits for its result. */
  send(method: string, params: Record<string, unknown> = {}): Promise<CdpResult> {
    if (this.closed) return Promise.reject(new Error(`Studio DevTools command ${method} came after the page was closed`));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Studio DevTools command ${method} timed out after 30000ms`));
      }, 30000);
      this.pending.set(id, {
        answered: (result) => { clearTimeout(timer); resolve(result); },
        failed: (error) => { clearTimeout(timer); reject(error); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  /** Navigates and waits for the load event. */
  async goto(url: string, settleMs = 1500): Promise<void> {
    await this.send("Page.navigate", { url });
    await new Promise((r) => setTimeout(r, settleMs));
  }

  /** Reloads the page (a hash-only navigation does not reload, so journeys that need a fresh app state call this). */
  async reload(settleMs = 1500): Promise<void> {
    await this.send("Page.reload");
    await new Promise((r) => setTimeout(r, settleMs));
  }

  /** Runs an expression in the page and returns its JSON value. */
  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) throw new Error(`page evaluation failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value as T;
  }

  /** Polls a page expression until it is truthy, or throws naming what never happened and what the page looked like. */
  async waitFor(expression: string, what: string, timeoutMs = 60000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastProbeError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval<boolean>(`Boolean(${expression})`)) return;
        lastProbeError = "";
      } catch (error) {
        lastProbeError = error instanceof Error ? error.message : String(error);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    const errSuffix = this.errors.length ? `; browser errors: ${this.errors.join("; ")}` : "";
    const probeSuffix = lastProbeError ? `; the last probe failed: ${lastProbeError}` : "";
    throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}${errSuffix}${probeSuffix}; ${await this.describePage()}`);
  }

  /** Summarises where the page is (address, load state, visible text), or says it did not answer, for a timeout message. */
  private async describePage(): Promise<string> {
    const answer = this.eval<string>(`JSON.stringify({ href: location.href, readyState: document.readyState, text: (document.body?.innerText ?? "").replace(/\\s+/g, " ").slice(0, 300) })`);
    const silent = new Promise<string>((resolve) => setTimeout(() => resolve("the page did not answer within 5s"), 5000).unref());
    try {
      return `page: ${await Promise.race([answer, silent])}`;
    } catch (error) {
      return `page: could not be read (${error instanceof Error ? error.message : String(error)})`;
    }
  }

  /** Presses and releases one key the way a user's keyboard would (it reaches the window listeners). */
  async key(key: string, options: { shift?: boolean } = {}): Promise<void> {
    const code = key === " " ? "Space" : key.length === 1 ? `Key${key.toUpperCase()}` : key;
    const vk: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, Escape: 27, Tab: 9, Enter: 13 };
    const base = { key, code, modifiers: options.shift ? 8 : 0, windowsVirtualKeyCode: vk[key] ?? key.toUpperCase().charCodeAt(0) };
    // Enter types a carriage return, as a real keyboard does; a one-character key types itself.
    const text = key === "Enter" ? "\r" : key.length === 1 ? key : undefined;
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(text !== undefined ? { text } : {}) });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  /** Clicks the first visible, enabled button whose accessible text or title contains `label` (or, with `exact`, whose trimmed text is `label`). */
  async clickButton(label: string, options: { exact?: boolean } = {}): Promise<void> {
    const clicked = await this.eval<boolean>(`(() => {
      const wanted = ${JSON.stringify(label)}.toLowerCase();
      const exact = ${JSON.stringify(Boolean(options.exact))};
      const button = [...document.querySelectorAll('button')].find((b) => (exact ? b.textContent.trim().toLowerCase() === wanted : ((b.getAttribute('title') ?? '') + ' ' + (b.getAttribute('aria-label') ?? '') + ' ' + b.textContent).toLowerCase().includes(wanted)) && b.offsetParent !== null && !b.disabled);
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`no enabled button matching "${label}" is on the page`);
  }

  /** Picks the option labelled `label` in the pick list matching `selector`. */
  async choose(selector: string, label: string): Promise<void> {
    const chosen = await this.eval<boolean>(`(() => {
      const list = document.querySelector(${JSON.stringify(selector)});
      const option = [...(list?.options ?? [])].find((o) => o.textContent.trim() === ${JSON.stringify(label)});
      if (!option || list.disabled) return false;
      list.value = option.value;
      list.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!chosen) throw new Error(`"${label}" cannot be picked in ${selector}`);
  }

  /** PNG bytes of the element matching `selector` (the whole element rectangle). */
  async screenshot(selector: string): Promise<Buffer> {
    const rect = await this.eval<{ x: number; y: number; width: number; height: number } | null>(
      `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
    );
    if (!rect) throw new Error(`nothing on the page matches ${selector}`);
    const shot = await this.send("Page.captureScreenshot", { format: "png", clip: { ...rect, scale: 1 } });
    return Buffer.from(shot.data ?? "", "base64");
  }

  /** Enables Fetch interception for whichever Request and Response patterns are active, without pausing unrelated streams. */
  private async syncFetchEnable(): Promise<void> {
    const patterns: Array<{ urlPattern: string; requestStage: "Request" | "Response" }> = [];
    if (this.interceptRules.length > 0 || this.holdRules.length > 0) {
      patterns.push({ urlPattern: "*/api/*", requestStage: "Request" });
    }
    const responsePaths = new Set(this.holdResponseRules.map((r) => r.urlPath));
    for (const urlPath of responsePaths) {
      patterns.push({ urlPattern: `*${urlPath}`, requestStage: "Response" });
    }
    await this.send("Fetch.enable", { patterns });
  }

  /**
   * Answers every `method` request whose URL path is exactly `urlPath` with `respond`'s fake JSON instead of
   * letting it reach the server, which is how a journey makes a model-backed endpoint deterministic while
   * every other request (saves, reloads, the edit log) stays real.
   */
  async intercept(method: string, urlPath: string, respond: (req: InterceptedRequest) => FakeResponse): Promise<void> {
    this.interceptRules.push({ method, urlPath, respond });
    await this.syncFetchEnable();
  }

  /**
   * Holds every `method` request whose URL path is exactly `urlPath` before it reaches the server, so a journey
   * can act on the page while that answer is still in flight; the returned function releases them (and any later
   * match) to the real server unchanged.
   */
  async hold(method: string, urlPath: string): Promise<() => void> {
    const rule = { method, urlPath, released: false, paused: [] as string[] };
    this.holdRules.push(rule);
    await this.syncFetchEnable();
    return () => {
      rule.released = true;
      for (const requestId of rule.paused.splice(0)) this.answerRequest("Fetch.continueRequest", { requestId });
    };
  }

  /**
   * Lets `method` requests to `urlPath` reach the real server, then holds their HTTP response in flight so a
   * journey can test live SSE events arriving before the HTTP reply returns to the page.
   */
  async holdResponse(method: string, urlPath: string): Promise<HeldResponse> {
    const rule = { method, urlPath, released: false, paused: [] as string[], waiters: [] as Array<() => void> };
    this.holdResponseRules.push(rule);
    await this.syncFetchEnable();
    return {
      waitUntilPaused: (timeoutMs = 15000): Promise<void> => {
        if (rule.paused.length > 0) return Promise.resolve();
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error(`timed out after ${timeoutMs}ms waiting for ${method} ${urlPath} response to pause`));
          }, timeoutMs);
          rule.waiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      },
      release: () => {
        rule.released = true;
        for (const requestId of rule.paused.splice(0)) this.answerRequest("Fetch.continueResponse", { requestId });
      },
    };
  }

  /** Sends the answer to a paused request. Nobody waits for it: a failure is an error of this page, and a page that was closed needs no answer. */
  private answerRequest(method: string, params: Record<string, unknown>): void {
    this.send(method, params).catch((error: Error) => {
      if (!this.closed) this.errors.push(error.message);
    });
  }

  /** Fulfils a paused request or response from the first matching rule, or lets it continue untouched. */
  private answerPausedRequest(
    requestId: string,
    request: { url: string; method: string; postData?: string },
    responseStatusCode?: number,
  ): void {
    const urlPath = new URL(request.url).pathname;
    if (responseStatusCode !== undefined) {
      const held = this.holdResponseRules.find((r) => !r.released && r.method === request.method && r.urlPath === urlPath);
      if (held) {
        held.paused.push(requestId);
        for (const wake of held.waiters.splice(0)) wake();
        return;
      }
      this.answerRequest("Fetch.continueResponse", { requestId });
      return;
    }
    const held = this.holdRules.find((r) => !r.released && r.method === request.method && r.urlPath === urlPath);
    if (held) {
      held.paused.push(requestId);
      return;
    }
    const rule = this.interceptRules.find((r) => r.method === request.method && r.urlPath === urlPath);
    if (!rule) {
      this.answerRequest("Fetch.continueRequest", { requestId });
      return;
    }
    const answer = rule.respond({ url: request.url, method: request.method, body: request.postData });
    this.answerRequest("Fetch.fulfillRequest", {
      requestId,
      responseCode: answer.status ?? 200,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(JSON.stringify(answer.json)).toString("base64"),
    });
  }

  /** Focuses the first element matching `selector` (a text field) so typing lands in it. */
  async focus(selector: string): Promise<void> {
    const ok = await this.eval<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.focus(); return document.activeElement === e; })()`);
    if (!ok) throw new Error(`could not focus ${selector}`);
  }

  /** Dispatches real pointer press, move and release on the centre of the first hittable element matching `selector`. */
  async drag(selector: string, dx: number, dy: number): Promise<void> {
    await this.waitFor(
      `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`,
      `control ready for pointer input (${selector})`,
    );
    const box = await this.eval<{ x: number; y: number }>(
      `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + dx, y: box.y + dy, buttons: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x + dx, y: box.y + dy, button: "left", buttons: 0, clickCount: 1 });
  }

  /** Answers the window that every Undo opens with yes, and waits until it is gone. */
  async confirmUndo(): Promise<void> {
    const inWindow = `[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === "Undo")`;
    await this.waitFor(inWindow, "the window that asks before an Undo");
    await this.eval(`${inWindow}.click()`);
    await this.waitFor(`!document.querySelector('[role="dialog"]')`, "the Undo to be done");
  }

  /** Types text into the focused field the way a user's keyboard would (a real input event per insertion, so controlled React fields update). */
  async typeText(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  /** Opens another tab inside the exact same Chrome browser context, sharing its HTTP/1.1 connection pool and SharedWorker. */
  async openTab(): Promise<StudioPage> {
    const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/new?about:blank`, {
      method: "PUT",
      signal: AbortSignal.timeout(LOCAL_REQUEST_MS),
    });
    if (!res.ok) throw new Error(`could not open a new Chrome tab (HTTP ${res.status})`);
    const target = (await res.json()) as { id: string; webSocketDebuggerUrl: string };
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("could not connect to new Chrome tab"));
    });
    const tab = new StudioPage(ws, this.browser, this.profile, this.debugPort, target.id, false);
    await tab.send("Runtime.enable");
    await tab.send("Page.enable");
    return tab;
  }

  /** Closes this tab (or the whole Chrome browser and profile when called on the root page). */
  async close(): Promise<void> {
    this.closed = true;
    // Chrome answers nothing any more. A command left waiting would fail half a minute later, inside whatever test runs then.
    for (const command of this.pending.values()) command.failed(new Error("the Studio page was closed"));
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
    if (!this.ownsBrowser) {
      if (this.targetId) {
        try {
          await fetch(`http://127.0.0.1:${this.debugPort}/json/close/${this.targetId}`, {
            signal: AbortSignal.timeout(LOCAL_REQUEST_MS),
          });
        } catch {
          // Tab already closed or browser shutting down.
        }
      }
      return;
    }
    try {
      const exited = new Promise((r) => this.browser.once("exit", r));
      try {
        process.kill(-this.browser.pid!, "SIGKILL");
      } catch {
        this.browser.kill("SIGKILL");
      }
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
      // Helpers can outlive the main process by a moment and write into the profile as they die.
      await new Promise((r) => setTimeout(r, 300));
    } catch {
      // Process already terminated.
    }
    try {
      fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (err: unknown) {
      console.warn(`[studio] profile cleanup warning: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
