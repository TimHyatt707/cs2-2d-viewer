// Talks to the match bot (match-bot/), a separate program that follows your CS2 match history and
// downloads new demos. The Windows app can run it itself; otherwise it runs in Docker on this
// computer or a server, and the app connects to its API with the address and token its installer
// prints.

export interface BotSettings {
  url: string;
  token: string;
  /** The bot the Windows app runs itself: its address and token come from the app each time. */
  embedded?: boolean;
}

/** What's saved for the app's built-in bot. */
export const EMBEDDED_BOT: BotSettings = { url: "", token: "", embedded: true };

export type BotMatchStatus = "pending" | "downloaded" | "no-demo" | "expired" | "failed";

export interface BotMatch {
  matchId: string;
  shareCode: string;
  status: BotMatchStatus;
  /** When the match was played (ms since the epoch). */
  matchTime: number | null;
  map: string | null;
  /** Demo file name and size, once downloaded. */
  name: string | null;
  size: number | null;
  error: string | null;
  players: string[];
}

export interface BotPlayer {
  steamId: string;
  lastCode: string;
  backfilling: boolean;
  error: string | null;
}

/** Where a bot-account login started from the app stands. */
export type BotLogin =
  | { step: "idle" }
  | { step: "working" }
  | { step: "code"; emailDomain: string | null; wrong: boolean }
  | { step: "error"; message: string };

export interface BotStatus {
  version: number;
  /** Logged in to Steam. */
  connected: boolean;
  /** Someone is playing a game on the bot account (the bot waits for them). */
  accountInUse: boolean;
  /** The bot account's SteamID64 while logged in (bot version 2+). */
  account?: string | null;
  /** Why the bot can't log in with its saved login, so it needs a password login (bot version 2+). */
  tokenIssue?: string | null;
  login?: BotLogin;
  lastPoll: number | null;
  pollMinutes: number;
  players: BotPlayer[];
  matches: BotMatch[];
}

const KEY = "cs2v.matchBot";
export const DEFAULT_BOT_URL = "http://127.0.0.1:8730";

export function loadBotSettings(): BotSettings | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (v?.embedded === true) return EMBEDDED_BOT;
    return v && typeof v.url === "string" && typeof v.token === "string" ? { url: v.url, token: v.token } : null;
  } catch {
    return null;
  }
}

export function saveBotSettings(s: BotSettings | null) {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** Accepts "192.168.1.20", "bot.lan:8730" or a full URL; returns e.g. "http://192.168.1.20:8730". */
export function normalizeBotUrl(input: string): string {
  let s = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  const u = new URL(s);
  if (!u.port && u.protocol === "http:") u.port = "8730";
  return u.origin;
}

export class BotError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T>(s: BotSettings, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${s.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${s.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(method === "GET" ? 10_000 : 60_000),
    });
  } catch {
    throw new BotError(0, `Can't reach the match bot at ${s.url}.`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) throw new BotError(401, "The match bot didn't accept the token.");
    throw new BotError(res.status, data?.error ?? `The match bot answered HTTP ${res.status}.`);
  }
  return data as T;
}

export const botStatus = (s: BotSettings) => call<BotStatus>(s, "GET", "/api/status");
export const botCheckNow = (s: BotSettings) => call<unknown>(s, "POST", "/api/check");
export const botFollow = (s: BotSettings, p: { steamId: string; authCode: string; shareCode: string }) =>
  call<{ steamId: string }>(s, "POST", "/api/players", p);
export const botUnfollow = (s: BotSettings, steamId: string) => call<unknown>(s, "DELETE", `/api/players/${steamId}`);
export const botLogin = (s: BotSettings, accountName: string, password: string) =>
  call<{ login: BotLogin; account: string | null }>(s, "POST", "/api/login", { accountName, password });
export const botLoginCode = (s: BotSettings, code: string) => call<{ login: BotLogin; account: string | null }>(s, "POST", "/api/login/code", { code });
export const botLoginCancel = (s: BotSettings) => call<{ login: BotLogin }>(s, "POST", "/api/login/cancel");
export const botBackfill = (s: BotSettings, shareCode: string) => call<{ steamId: string }>(s, "POST", "/api/backfill", { shareCode });

/**
 * Downloads a saved demo from the bot as a File. Its name and date match the file in the bot's
 * demos folder, so it shares the replay cache with the same demo opened from that folder.
 */
export async function botDownload(s: BotSettings, m: BotMatch, onProgress?: (fraction: number) => void): Promise<File> {
  let res: Response;
  try {
    res = await fetch(`${s.url}/api/demos/${m.matchId}`, { headers: { Authorization: `Bearer ${s.token}` } });
  } catch {
    throw new BotError(0, `Can't reach the match bot at ${s.url}.`);
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => null);
    throw new BotError(res.status, data?.error ?? `The match bot answered HTTP ${res.status}.`);
  }
  const total = Number(res.headers.get("Content-Length")) || m.size || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) onProgress?.(got / total);
  }
  return new File(chunks as BlobPart[], m.name ?? `match_${m.matchId}.dem`, { lastModified: m.matchTime ?? Date.now() });
}
