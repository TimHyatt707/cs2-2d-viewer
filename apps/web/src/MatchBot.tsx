import { useCallback, useEffect, useMemo, useState } from "react";
import { isDesktop } from "./demo-source/desktop";
import { botInstall, botSetupStatus, botStart, dockerStart, embeddedBotStatus, type BotSetupStatus, type EmbeddedBotStatus } from "./demo-source/bot-setup";
import { EmbeddedSettings, EmbeddedStopped, LeftoverEmbeddedBot, LocalBotSetup, RemoveLocalBot, SetupLog, useSetupLog } from "./BotSetup";
import { prettyMapName } from "@cs2v/map-data";
import {
  botBackfill,
  botCheckNow,
  botDownload,
  botFollow,
  botLogin,
  botLoginCode,
  botLoginCancel,
  botStatus,
  botUnfollow,
  DEFAULT_BOT_URL,
  loadBotSettings,
  normalizeBotUrl,
  saveBotSettings,
  type BotLogin,
  type BotMatch,
  type BotSettings,
  type BotStatus,
} from "./demo-source/bot";
import "./match-bot.css";

const REFRESH_MS = 15_000;
const DESKTOP = isDesktop();
const PAGE = 10;

const TAGS: Record<BotMatch["status"], { text: string; cls: string }> = {
  downloaded: { text: "", cls: "" },
  pending: { text: "Waiting", cls: "wait" },
  "no-demo": { text: "No demo", cls: "off" },
  expired: { text: "Expired", cls: "off" },
  failed: { text: "Failed", cls: "bad" },
};

/** The "Match bot" panel: matches the bot has found, and following players / backfilling. */
export function MatchBot({ onOpen, busy, onError }: { onOpen: (f: File) => void; busy: boolean; onError: (message: string) => void }) {
  // What's saved: a bot's address and token, or "the bot inside the app".
  const [saved, setSaved] = useState<BotSettings | null>(loadBotSettings);
  const [editing, setEditing] = useState(false);
  // The bot inside the app gets a new address each time it starts; ask the app for it.
  const [emb, setEmb] = useState<EmbeddedBotStatus | null>(null);
  const checkEmbedded = useCallback(() => {
    if (saved?.embedded) embeddedBotStatus().then(setEmb, () => setEmb(null));
  }, [saved]);
  useEffect(() => {
    if (!saved?.embedded) return setEmb(null);
    checkEmbedded();
    const t = setInterval(checkEmbedded, 5000);
    return () => clearInterval(t);
  }, [saved, checkEmbedded]);
  // Where to reach the bot now (null while the bot inside the app isn't running).
  const settings = useMemo<BotSettings | null>(
    () => (saved?.embedded ? (emb?.running && emb.url && emb.token ? { url: emb.url, token: emb.token, embedded: true } : null) : saved),
    [saved, emb?.running, emb?.url, emb?.token],
  );
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [downloading, setDownloading] = useState<{ id: string; pct: number } | null>(null);
  const [relogin, setRelogin] = useState(false);

  const refresh = useCallback(async () => {
    if (!settings) return;
    try {
      setStatus(await botStatus(settings));
      setProblem(null);
    } catch (e) {
      setProblem((e as Error).message);
    }
  }, [settings]);

  useEffect(() => {
    if (!settings) return;
    refresh();
    const t = setInterval(() => !document.hidden && refresh(), REFRESH_MS);
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const connect = (s: BotSettings) => {
    saveBotSettings(s);
    setSaved(s);
    setStatus(null);
    setProblem(null);
    setEditing(false);
  };
  const connectForm = (
    <ConnectForm
      initial={saved?.embedded ? null : saved}
      onSave={connect}
      onDisconnect={
        saved
          ? () => {
              saveBotSettings(null);
              setSaved(null);
              setStatus(null);
              setEditing(false);
            }
          : undefined
      }
    />
  );

  const forget = () => {
    saveBotSettings(null);
    setSaved(null);
    setStatus(null);
    setEditing(false);
  };

  if (!saved && DESKTOP && !editing) {
    return (
      <section className="panel bot">
        <div className="panel-head">
          <b>Match bot</b>
        </div>
        <LocalBotSetup onConnect={connect} remoteForm={connectForm} />
      </section>
    );
  }

  if (!saved || editing) {
    return (
      <section className="panel bot">
        <div className="panel-head">
          <b>Match bot</b>
          {saved && <button onClick={() => setEditing(false)}>Cancel</button>}
        </div>
        {saved?.embedded ? (
          <>
            <EmbeddedSettings
              onRemoved={forget}
              onDone={() => {
                setEditing(false);
                setStatus(null);
                checkEmbedded();
              }}
            />
          </>
        ) : (
          <>
            {connectForm}
            {DESKTOP && saved && <RemoveLocalBot onRemoved={forget} />}
            {DESKTOP && saved && <LeftoverEmbeddedBot />}
          </>
        )}
      </section>
    );
  }

  if (!settings) {
    // The bot inside the app isn't running (yet).
    return (
      <section className="panel bot">
        <div className="panel-head">
          <b>
            Match bot <span className="bot-state wait">Stopped</span>
          </b>
          <span>
            <button onClick={() => setEditing(true)}>Settings</button>
          </span>
        </div>
        <EmbeddedStopped onStarted={checkEmbedded} />
      </section>
    );
  }

  const act = async (fn: () => Promise<string>) => {
    setNote(null);
    try {
      setNote(await fn());
      setTimeout(refresh, 1500);
      setTimeout(refresh, 12_000); // the bot applies changes within ~10 s
      return true;
    } catch (e) {
      setNote(`⚠ ${(e as Error).message}`);
      return false;
    }
  };

  const open = async (m: BotMatch) => {
    setDownloading({ id: m.matchId, pct: 0 });
    try {
      const f = await botDownload(settings, m, (x) => setDownloading({ id: m.matchId, pct: x }));
      onOpen(f);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setDownloading(null);
    }
  };

  const matches = status?.matches ?? [];
  const shown = showAll ? matches : matches.slice(0, PAGE);
  const state = problem
    ? { cls: "bad", text: "Unreachable" }
    : !status
      ? { cls: "wait", text: "Connecting" }
      : status.accountInUse
        ? { cls: "wait", text: "Bot account in use" }
        : status.connected
          ? { cls: "ok", text: "Online" }
          : { cls: "wait", text: "Not logged in to Steam" };

  return (
    <section className="panel bot">
      <div className="panel-head">
        <b>
          Match bot <span className={`bot-state ${state.cls}`}>{state.text}</span>
        </b>
        <span>
          <button disabled={!status} onClick={() => act(async () => (await botCheckNow(settings), "Checking for new matches now."))}>
            Check now
          </button>
          <button onClick={() => setEditing(true)}>Settings</button>
        </span>
      </div>

      {problem && (
        <p className="bot-problem">
          {problem} <button onClick={refresh}>Retry</button>
        </p>
      )}
      {DESKTOP && !settings.embedded && <LocalBotControls settings={settings} reachable={!problem} onChanged={refresh} />}
      {status && !problem && (status.tokenIssue || relogin || (status.login && status.login.step !== "idle")) ? (
        <BotLoginForm
          settings={settings}
          initial={status.login ?? { step: "idle" }}
          reason={status.tokenIssue ?? null}
          onDone={() => {
            setRelogin(false);
            refresh();
          }}
          onCancel={status.tokenIssue ? undefined : () => setRelogin(false)}
        />
      ) : (
        status &&
        !status.connected &&
        !status.accountInUse &&
        !problem && <p className="muted">The bot isn't connected to Steam right now. It keeps retrying on its own.</p>
      )}

      {status &&
        (matches.length === 0 ? (
          <p className="muted">
            {status.players.length === 0 ? "Not following anyone yet. Follow a player below." : "No matches yet. New ones show up here after the next check."}
          </p>
        ) : (
          <ul className="rows bot-rows">
            {shown.map((m) => {
              const tag = TAGS[m.status];
              const dl = downloading?.id === m.matchId;
              return (
                <li key={m.matchId}>
                  <button
                    disabled={m.status !== "downloaded" || busy || downloading !== null}
                    title={m.error ?? m.name ?? undefined}
                    onClick={() => open(m)}
                  >
                    <span className="row-map">{m.map ? prettyMapName(m.map) : "Match"}</span>
                    <span className="row-name">{m.matchTime ? when(m.matchTime) : "Time unknown"}</span>
                    {dl ? (
                      <span className="bot-tag wait">{Math.round(downloading.pct * 100)}%</span>
                    ) : (
                      tag.text && <span className={`bot-tag ${tag.cls}`}>{tag.text}</span>
                    )}
                    {m.size ? <span className="row-meta">{(m.size / 1e6).toFixed(0)} MB</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ))}
      {matches.length > PAGE && (
        <button className="desk-more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${matches.length}`}
        </button>
      )}

      {status && (
        <p className="bot-meta">
          Following {status.players.length} player{status.players.length === 1 ? "" : "s"} · checks every {status.pollMinutes} min
          {status.lastPoll ? ` · last check ${ago(status.lastPoll)}` : ""}
          {status.account && (
            <>
              {" · "}bot account <code>{status.account}</code>{" "}
              {status.version >= 2 && !relogin && (
                <button className="bot-link" onClick={() => setRelogin(true)}>
                  log in as another account
                </button>
              )}
            </>
          )}
        </p>
      )}
      {note && <p className={note.startsWith("⚠") ? "bot-problem" : "bot-note"}>{note.replace(/^⚠ /, "")}</p>}

      {status && (
        <>
          <details className="bot-more">
            <summary>Fetch older matches</summary>
            <BackfillForm onSubmit={(code) => act(async () => `Backfilling from that match (player ${(await botBackfill(settings, code)).steamId}).`)} />
          </details>
          <details className="bot-more">
            <summary>Players</summary>
            <ul className="bot-players">
              {status.players.map((p) => (
                <PlayerRow key={p.steamId} player={p} onRemove={() => act(async () => (await botUnfollow(settings, p.steamId), `Stopped following ${p.steamId}.`))} />
              ))}
            </ul>
            <FollowForm onSubmit={(d) => act(async () => `Now following ${(await botFollow(settings, d)).steamId}.`)} />
          </details>
        </>
      )}
    </section>
  );
}

function ConnectForm({ initial, onSave, onDisconnect }: { initial: BotSettings | null; onSave: (s: BotSettings) => void; onDisconnect?: () => void }) {
  const [url, setUrl] = useState(initial?.url ?? DEFAULT_BOT_URL);
  const [token, setToken] = useState(initial?.token ?? "");
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  return (
    <form
      className="bot-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        let s: BotSettings;
        try {
          s = { url: normalizeBotUrl(url), token: token.trim() };
        } catch {
          setError("That isn't a valid address.");
          return;
        }
        setTesting(true);
        try {
          await botStatus(s);
          onSave(s);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setTesting(false);
        }
      }}
    >
      <p className="muted">
        Connect to your match bot to see and open the matches it downloads. The bot's installer prints the address and token.
      </p>
      <label>
        Address
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={DEFAULT_BOT_URL} spellCheck={false} />
      </label>
      <label>
        Token
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} spellCheck={false} autoComplete="off" />
      </label>
      {error && <p className="bot-problem">{error}</p>}
      <div className="bot-actions">
        <button type="submit" disabled={testing || !token.trim()}>
          {testing ? "Connecting…" : "Connect"}
        </button>
        {onDisconnect && (
          <button type="button" className="ghost" onClick={onDisconnect}>
            Disconnect
          </button>
        )}
      </div>
    </form>
  );
}

function BackfillForm({ onSubmit }: { onSubmit: (code: string) => Promise<boolean> }) {
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  return (
    <form
      className="bot-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setSending(true);
        if (await onSubmit(code)) setCode("");
        setSending(false);
      }}
    >
      <p className="muted">
        Paste the share code of an older match. The bot downloads it and every match after it that it doesn't have yet. Valve deletes demos after a
        few weeks, so older ones can't be fetched.
      </p>
      <div className="bot-inline">
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx" spellCheck={false} />
        <button type="submit" disabled={sending || !code.trim()}>
          {sending ? "Checking…" : "Backfill"}
        </button>
      </div>
    </form>
  );
}

function PlayerRow({ player, onRemove }: { player: BotStatus["players"][number]; onRemove: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <li>
      <code>{player.steamId}</code>
      {player.backfilling && <span className="bot-tag wait">Backfilling</span>}
      {player.error && (
        <span className="bot-tag bad" title={player.error}>
          Problem
        </span>
      )}
      <span className="bot-grow" />
      {confirm ? (
        <>
          <button className="danger" onClick={onRemove}>
            Stop following
          </button>
          <button className="ghost" onClick={() => setConfirm(false)}>
            Keep
          </button>
        </>
      ) : (
        <button className="row-x" title="Stop following this player" onClick={() => setConfirm(true)}>
          ×
        </button>
      )}
      {player.error && <p className="bot-player-error">{player.error}</p>}
    </li>
  );
}

function FollowForm({ onSubmit }: { onSubmit: (d: { steamId: string; authCode: string; shareCode: string }) => Promise<boolean> }) {
  const [d, setD] = useState({ steamId: "", authCode: "", shareCode: "" });
  const [sending, setSending] = useState(false);
  const set = (k: keyof typeof d) => (e: React.ChangeEvent<HTMLInputElement>) => setD({ ...d, [k]: e.target.value });
  return (
    <form
      className="bot-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setSending(true);
        if (await onSubmit(d)) setD({ steamId: "", authCode: "", shareCode: "" });
        setSending(false);
      }}
    >
      <p className="muted">
        Follow another player. They make a match history authentication code at Steam Support (Counter-Strike 2 → match history). The same page shows
        their latest share code.
      </p>
      <label>
        SteamID64
        <input value={d.steamId} onChange={set("steamId")} placeholder="7656119…" spellCheck={false} />
      </label>
      <label>
        Authentication code
        <input value={d.authCode} onChange={set("authCode")} placeholder="AAAA-AAAAA-AAAA" spellCheck={false} autoComplete="off" />
      </label>
      <label>
        Recent share code
        <input value={d.shareCode} onChange={set("shareCode")} placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx" spellCheck={false} />
      </label>
      <div className="bot-actions">
        <button type="submit" disabled={sending || !d.steamId.trim() || !d.authCode.trim() || !d.shareCode.trim()}>
          {sending ? "Checking with Steam…" : "Follow"}
        </button>
      </div>
    </form>
  );
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function ago(ms: number): string {
  const m = (Date.now() - ms) / 60000;
  if (m < 1) return "just now";
  if (m < 60) return `${Math.round(m)} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

/** Logs the bot's Steam account in: name and password, then the Steam Guard code. */
function BotLoginForm({
  settings,
  initial,
  reason,
  onDone,
  onCancel,
}: {
  settings: BotSettings;
  initial: BotLogin;
  reason: string | null;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [login, setLogin] = useState<BotLogin>(initial);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(initial.step === "error" ? initial.message : null);

  const send = async (fn: () => Promise<{ login: BotLogin }>) => {
    setSending(true);
    setError(null);
    try {
      const r = await fn();
      setLogin(r.login);
      if (r.login.step === "error") setError(r.login.message);
      if (r.login.step === "idle") onDone();
      if (r.login.step === "working") setError("Steam is taking a while to answer. Check again in a moment.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
      setPassword("");
    }
  };

  if (login.step === "code") {
    return (
      <form
        className="bot-form bot-login"
        onSubmit={(e) => {
          e.preventDefault();
          send(() => botLoginCode(settings, code)).then(() => setCode(""));
        }}
      >
        <p className="muted">
          {login.wrong ? "That code didn't work. " : ""}
          {login.emailDomain
            ? `Steam emailed a Steam Guard code to the bot account's address at ${login.emailDomain}.`
            : "Enter the code from the Steam mobile app's authenticator for the bot account."}
        </p>
        <div className="bot-inline">
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Steam Guard code" spellCheck={false} autoComplete="one-time-code" autoFocus />
          <button type="submit" disabled={sending || code.trim().length < 5}>
            {sending ? "Logging in…" : "Log in"}
          </button>
          <button
            type="button"
            className="ghost"
            disabled={sending}
            onClick={async () => {
              await botLoginCancel(settings).catch(() => undefined);
              setLogin({ step: "idle" });
              onCancel?.();
              onDone();
            }}
          >
            Cancel
          </button>
        </div>
        {error && <p className="bot-problem">{error}</p>}
      </form>
    );
  }

  return (
    <form
      className="bot-form bot-login"
      onSubmit={(e) => {
        e.preventDefault();
        send(() => botLogin(settings, name, password));
      }}
    >
      <p className="muted">
        {reason ? `${reason} ` : ""}Log in with the Steam account the bot should use; an alt or a new free account is best. The password only goes to
        Steam; the bot keeps a login token instead.
      </p>
      <label>
        Account name
        <input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoComplete="off" />
      </label>
      <label>
        Password
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
      </label>
      {error && <p className="bot-problem">{error}</p>}
      <div className="bot-actions">
        <button type="submit" disabled={sending || !name.trim() || !password}>
          {sending ? "Logging in…" : "Log in"}
        </button>
        {onCancel && (
          <button type="button" className="ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/**
 * For a bot this app set up on this PC: starts it (or Docker) when it can't be reached, and
 * offers to update it when the app carries a newer version.
 */
function LocalBotControls({ settings, reachable, onChanged }: { settings: BotSettings; reachable: boolean; onChanged: () => void }) {
  const [local, setLocal] = useState<BotSetupStatus | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const log = useSetupLog();

  useEffect(() => {
    botSetupStatus().then(setLocal, () => setLocal(null));
  }, [reachable]);

  const mine = local?.installed && local.address === settings.url && local.token === settings.token;
  if (!local || !mine) return null;

  const run = async (fn: () => Promise<void>) => {
    setWorking(true);
    setError(null);
    log.clear();
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
      setLocal(await botSetupStatus().catch(() => null));
      setTimeout(onChanged, 3000);
    }
  };

  let body = null;
  if (!local.dockerRunning) {
    body = (
      <>
        <span>Docker Desktop isn't running, so the bot is stopped.</span>
        <button disabled={working} onClick={() => dockerStart().catch((e) => setError(String(e)))}>
          Start Docker Desktop
        </button>
      </>
    );
  } else if (!reachable && local.container !== "running") {
    body = (
      <>
        <span>The bot is stopped.</span>
        <button disabled={working} onClick={() => run(botStart)}>
          {working ? "Starting…" : "Start bot"}
        </button>
      </>
    );
  } else if (!local.upToDate) {
    body = (
      <>
        <span>This app has a newer version of the bot.</span>
        <button disabled={working} onClick={() => run(() => botInstall(null, null))}>
          {working ? "Updating…" : "Update bot"}
        </button>
      </>
    );
  }
  if (!body && !log.lines.length && !error) return null;
  return (
    <div className="bot-form">
      {body && <div className="bot-found">{body}</div>}
      {error && <p className="bot-problem">{error}</p>}
      {working && <SetupLog lines={log.lines} />}
    </div>
  );
}
