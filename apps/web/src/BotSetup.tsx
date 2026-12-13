// Setting up the match bot on this computer from the desktop app. Two ways:
// - inside the app (embedded_bot.rs): runs while the app is open or in the tray; nothing to install;
// - as an always-on Docker service (bot_setup.rs): checks Docker, then builds and starts it.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  botInstall,
  botSetupStatus,
  botUninstall,
  DOCKER_DOCS,
  DOCKER_DOWNLOAD,
  DOCKER_WINGET,
  dockerInstall,
  dockerStart,
  embeddedBotRemove,
  embeddedBotSetup,
  embeddedBotStart,
  embeddedBotStatus,
  getPrefs,
  onBotSetupLog,
  setPrefs,
  type AppPrefs,
  type EmbeddedBotStatus,
  openLink,
  STEAM_API_KEY_PAGE,
  type BotSetupStatus,
} from "./demo-source/bot-setup";
import { pickFolder } from "./demo-source/desktop";
import { EMBEDDED_BOT, type BotSettings } from "./demo-source/bot";

/** Shown when the app isn't connected to a bot yet: run one in the app, set up a Docker one, or connect to one elsewhere. */
export function LocalBotSetup({ onConnect, remoteForm }: { onConnect: (s: BotSettings) => void; remoteForm: ReactNode }) {
  const [st, setSt] = useState<BotSetupStatus | null>(null);
  const [emb, setEmb] = useState<EmbeddedBotStatus | null>(null);
  const [mode, setMode] = useState<"choose" | "embedded" | "docker" | "remote">("choose");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await botSetupStatus();
      setSt(s);
      return s;
    } catch (e) {
      setError(String(e));
      return null;
    }
  }, []);
  useEffect(() => {
    refresh();
    embeddedBotStatus().then(setEmb, () => setEmb(null));
  }, [refresh]);

  const back = (
    <button className="bot-link" onClick={() => setMode("choose")}>
      ← Back
    </button>
  );
  if (mode === "remote")
    return (
      <>
        {remoteForm}
        {back}
      </>
    );
  if (mode === "embedded" && emb) return <EmbeddedWizard emb={emb} onDone={() => onConnect(EMBEDDED_BOT)} onBack={() => setMode("choose")} />;
  if (mode === "docker" && st) return <SetupWizard st={st} refresh={refresh} onConnect={onConnect} onBack={() => setMode("choose")} />;

  return (
    <div className="bot-form">
      <p className="muted">The match bot downloads your new CS2 matches by itself. Choose where it runs:</p>
      {error && <p className="bot-problem">{error}</p>}
      {emb?.configured && (
        <div className="bot-found">
          <span>The bot inside this app is set up.</span>
          <button onClick={() => onConnect(EMBEDDED_BOT)}>Use it</button>
        </div>
      )}
      {st?.installed && st.token && st.address && (
        <div className="bot-found">
          <span>This app set up a Docker match bot on this PC.</span>
          <button onClick={() => onConnect({ url: st.address!, token: st.token! })}>Connect</button>
        </div>
      )}
      {st?.otherDir && st.otherToken && st.otherAddress && (
        <div className="bot-found">
          <span>
            Found a match bot set up from <code>{st.otherDir}</code>.
          </span>
          <button onClick={() => onConnect({ url: st.otherAddress!, token: st.otherToken! })}>Connect to it</button>
        </div>
      )}
      <div className="bot-choices">
        <button className="bot-choice" disabled={!emb?.available} onClick={() => setMode("embedded")}>
          <b>Inside this app</b>
          <span>Nothing else to install. Runs while the app is open, or in the system tray if you turn that on.</span>
          {emb && !emb.available && <span className="bot-problem">This build of the app doesn't include the bot.</span>}
        </button>
        <button className="bot-choice" disabled={!st} onClick={() => setMode("docker")}>
          <b>Docker service, always on</b>
          <span>Runs on its own in Docker Desktop, even with the app closed.{st?.installed ? " Change its settings or update it." : ""}</span>
        </button>
        <button className="bot-choice" onClick={() => setMode("remote")}>
          <b>On another computer</b>
          <span>Connect to a bot running on a server or another PC, with its address and token.</span>
        </button>
      </div>
    </div>
  );
}

/** Setting up (or changing) the bot that runs inside the app. */
function EmbeddedWizard({ emb, onDone, onBack }: { emb: EmbeddedBotStatus; onDone: () => void; onBack?: () => void }) {
  const [apiKey, setApiKey] = useState("");
  const [folder, setFolder] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = emb.configured;
  return (
    <form
      className="bot-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setWorking(true);
        setError(null);
        try {
          await embeddedBotSetup(apiKey.trim() || null, folder.trim() || null);
          onDone();
        } catch (err) {
          setError(String(err));
        } finally {
          setWorking(false);
        }
      }}
    >
      {!editing && (
        <p className="muted">
          The bot runs inside this app: while it's open, or in the system tray. After this, log in the bot account (a separate free Steam account, not
          your main one) and follow your player.
        </p>
      )}
      <ApiKeyField value={apiKey} onChange={setApiKey} keep={emb.hasApiKey} />
      <FolderField value={folder} onChange={setFolder} placeholder={emb.demosFolder ?? emb.defaultDemosFolder} />
      {error && <p className="bot-problem">{error}</p>}
      <div className="bot-actions">
        <button type="submit" disabled={working || (!emb.hasApiKey && !apiKey.trim())}>
          {working ? "Starting…" : editing ? "Save and restart the bot" : "Start the bot"}
        </button>
        {onBack && (
          <button type="button" className="ghost" disabled={working} onClick={onBack}>
            Back
          </button>
        )}
      </div>
    </form>
  );
}

/** Settings for the bot inside the app: its key and folder, running in the tray, removing it. */
export function EmbeddedSettings({ onRemoved, onDone }: { onRemoved: () => void; onDone: () => void }) {
  const [emb, setEmb] = useState<EmbeddedBotStatus | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    embeddedBotStatus().then(setEmb, (e) => setError(String(e)));
  }, []);
  return (
    <>
      {emb && <EmbeddedWizard emb={emb} onDone={onDone} />}
      <BackgroundPrefs />
      <div className="bot-form bot-remove">
        <p className="muted">
          <b>Remove the bot from the app</b>, for example to use a bot on a server instead (two bots logged in to the same Steam account keep logging
          each other out). Deletes its saved Steam login, its settings and its list of found matches. The demos it saved stay in their folder.
        </p>
        {error && <p className="bot-problem">{error}</p>}
        <div className="bot-actions">
          {confirm ? (
            <>
              <button
                className="danger"
                onClick={async () => {
                  try {
                    await embeddedBotRemove();
                    onRemoved();
                  } catch (e) {
                    setError(String(e));
                  }
                }}
              >
                Yes, remove it
              </button>
              <button className="ghost" onClick={() => setConfirm(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button className="ghost" onClick={() => setConfirm(true)}>
              Remove the bot
            </button>
          )}
        </div>
      </div>
    </>
  );
}

/** Keep running in the tray when the window closes; start with Windows. */
export function BackgroundPrefs() {
  const [prefs, setP] = useState<AppPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getPrefs().then(setP, () => setP(null));
  }, []);
  if (!prefs) return null;
  const change = async (next: AppPrefs) => {
    setError(null);
    try {
      setP(await setPrefs(next));
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div className="bot-form bot-prefs">
      <label className="bot-check">
        <input type="checkbox" checked={prefs.keepInTray} onChange={(e) => change({ keepInTray: e.target.checked, startWithWindows: e.target.checked && prefs.startWithWindows })} />
        Keep running in the system tray when I close the window, so the bot keeps downloading
      </label>
      <label className="bot-check">
        <input type="checkbox" checked={prefs.startWithWindows} onChange={(e) => change({ keepInTray: prefs.keepInTray || e.target.checked, startWithWindows: e.target.checked })} />
        Start with Windows, in the tray
      </label>
      {error && <p className="bot-problem">{error}</p>}
    </div>
  );
}

/** The bot inside the app isn't running: why, and a button to start it. */
export function EmbeddedStopped({ onStarted }: { onStarted: () => void }) {
  const [emb, setEmb] = useState<EmbeddedBotStatus | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () =>
      embeddedBotStatus().then(
        (s) => {
          if (!alive) return;
          setEmb(s);
          if (s.running) onStarted();
        },
        (e) => alive && setError(String(e)),
      );
    check();
    const t = setInterval(check, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [onStarted]);
  if (!emb) return null;
  if (!emb.configured) return <p className="bot-problem">The bot inside the app isn't set up anymore. Open Settings to set it up again.</p>;
  return (
    <div className="bot-form">
      <div className="bot-found">
        <span>{emb.exit ?? (emb.log.length ? "The bot isn't running." : "Starting the bot…")}</span>
        <button
          disabled={working}
          onClick={async () => {
            setWorking(true);
            setError(null);
            try {
              await embeddedBotStart();
              onStarted();
            } catch (e) {
              setError(String(e));
            } finally {
              setWorking(false);
            }
          }}
        >
          {working ? "Starting…" : "Start bot"}
        </button>
      </div>
      {error && <p className="bot-problem">{error}</p>}
      {emb.log.length > 0 && <SetupLog lines={emb.log.slice(-8)} />}
    </div>
  );
}

function ApiKeyField({ value, onChange, keep }: { value: string; onChange: (v: string) => void; keep: boolean }) {
  return (
    <>
      <label>
        Steam Web API key{keep ? " (leave empty to keep the current one)" : ""}
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="32 letters and digits" spellCheck={false} autoComplete="off" />
      </label>
      <p className="muted">
        Make one at{" "}
        <button type="button" className="bot-link" onClick={() => openLink(STEAM_API_KEY_PAGE)}>
          steamcommunity.com/dev/apikey
        </button>{" "}
        (any domain name works, e.g. localhost). It needs a Steam account that has spent $5; your main account is fine.
      </p>
    </>
  );
}

function FolderField({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label>
      Save demos in
      <div className="bot-inline">
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} />
        <button
          type="button"
          className="ghost"
          onClick={async () => {
            const p = await pickFolder();
            if (p) onChange(p);
          }}
        >
          Browse
        </button>
      </div>
    </label>
  );
}

function SetupWizard({
  st,
  refresh,
  onConnect,
  onBack,
}: {
  st: BotSetupStatus;
  refresh: () => Promise<BotSetupStatus | null>;
  onConnect: (s: BotSettings) => void;
  onBack: () => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [folder, setFolder] = useState("");
  const [working, setWorking] = useState<"docker" | "bot" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const log = useSetupLog();

  // While waiting for Docker to be installed or started, keep checking.
  useEffect(() => {
    if (st.dockerRunning || working) return;
    const t = setInterval(refresh, 4000);
    return () => clearInterval(t);
  }, [st.dockerRunning, working, refresh]);

  const run = async (kind: "docker" | "bot", fn: () => Promise<void>) => {
    setError(null);
    setWorking(kind);
    log.clear();
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(null);
      await refresh();
    }
  };

  const install = () =>
    run("bot", async () => {
      await botInstall(st.installed && !apiKey.trim() ? null : apiKey, folder.trim() || (st.installed ? null : st.defaultDemosFolder));
      const s = await refresh();
      if (s?.address && s.token) onConnect({ url: s.address, token: s.token });
    });

  const blockedByOther = Boolean(st.otherDir);

  return (
    <div className="bot-form">
      <p className="bot-step-head">
        <b>1. Docker Desktop</b>
        {st.dockerRunning && <span className="bot-ok">✓ Running</span>}
      </p>
      <p className="muted">
        The match bot runs in Docker Desktop, so Docker Desktop has to be installed, and running whenever you want new matches downloaded. It's free
        for personal use.
      </p>
      {!st.dockerInstalled && (
        <div className="bot-actions">
          <button disabled={working !== null} onClick={() => run("docker", dockerInstall)}>
            {working === "docker" ? "Installing…" : "Install Docker Desktop for me"}
          </button>
          <span className="muted">Uses winget. Windows asks for permission.</span>
        </div>
      )}
      {st.dockerInstalled && !st.dockerRunning && (
        <div className="bot-actions">
          <button onClick={() => dockerStart().catch((e) => setError(String(e)))}>Start Docker Desktop</button>
          <span className="muted">Waiting for Docker to start; this screen carries on by itself. The first start can take a few minutes.</span>
        </div>
      )}
      <details className="bot-howto" open={!st.dockerRunning}>
        <summary>{st.dockerInstalled ? "Help with Docker Desktop" : "Or install Docker Desktop yourself"}</summary>
        <p className="bot-howto-sub">With PowerShell (or Terminal), then continue from step 3:</p>
        <CopyCommand text={DOCKER_WINGET} />
        <p className="bot-howto-sub">Or with the installer from Docker's site:</p>
        <ol>
          <li>
            Download Docker Desktop for Windows (AMD64 for most PCs, ARM64 for Snapdragon laptops) from{" "}
            <button className="bot-link" onClick={() => openLink(DOCKER_DOWNLOAD)}>
              docker.com
            </button>
            .
          </li>
          <li>
            Run the installer. Keep <b>Use WSL 2 instead of Hyper-V</b> ticked.
          </li>
          <li>Restart Windows if the installer asks you to.</li>
          <li>Open Docker Desktop from the Start menu and accept its terms. Signing in to a Docker account isn't needed; you can skip it.</li>
          <li>
            Wait until the bottom-left corner says <b>Engine running</b>. This screen notices and moves on by itself.
          </li>
        </ol>
        <p className="muted">
          If Docker says WSL needs updating, run <code>wsl --update</code> in a terminal. If it says virtualization is off, turn on virtualization
          (Intel VT-x or AMD-V/SVM) in your PC's BIOS. Docker Desktop starts with Windows unless you turn that off in its settings (General → Start
          Docker Desktop when you sign in).{" "}
          <button className="bot-link" onClick={() => openLink(DOCKER_DOCS)}>
            Docker's install guide
          </button>
        </p>
      </details>

      <p className="bot-step-head">
        <b>2. Bot settings</b>
      </p>
      {blockedByOther ? (
        <p className="bot-problem">
          A match bot from <code>{st.otherDir}</code> is already set up. Connect to that one instead, or remove it first (run{" "}
          <code>docker compose down</code> in that folder).
        </p>
      ) : (
        <>
          <ApiKeyField value={apiKey} onChange={setApiKey} keep={st.installed} />
          <FolderField value={folder} onChange={setFolder} placeholder={st.installed ? "(keep current folder)" : st.defaultDemosFolder} />
        </>
      )}
      {error && <p className="bot-problem">{error}</p>}
      <div className="bot-actions">
        <button disabled={!st.dockerRunning || blockedByOther || working !== null || (!st.installed && !apiKey.trim())} onClick={install}>
          {working === "bot" ? "Setting up…" : st.installed ? "Update and restart bot" : "Set up bot"}
        </button>
        <button className="ghost" disabled={working !== null} onClick={onBack}>
          Back
        </button>
      </div>
      <SetupLog lines={log.lines} />
    </div>
  );
}

/** Output of the current setup step (docker build, winget), streamed from the app. */
export function useSetupLog() {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    const un = onBotSetupLog((line) => setLines((l) => [...l.slice(-199), line]));
    return () => {
      un.then((f) => f());
    };
  }, []);
  return { lines, clear: () => setLines([]) };
}

export function SetupLog({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    ref.current?.scrollTo(0, ref.current.scrollHeight);
  }, [lines]);
  if (!lines.length) return null;
  return (
    <pre className="bot-log" ref={ref}>
      {lines.join("\n")}
    </pre>
  );
}

/** A command to paste into PowerShell, with a copy button. */
function CopyCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="bot-cmd">
      <code>{text}</code>
      <button
        type="button"
        onClick={async () => {
          let ok = false;
          try {
            await navigator.clipboard.writeText(text);
            ok = true;
          } catch {
            // The web view may not allow the async clipboard; fall back to a hidden text box.
            const t = document.createElement("textarea");
            t.value = text;
            document.body.appendChild(t);
            t.select();
            ok = document.execCommand("copy");
            t.remove();
          }
          if (ok) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** For the bot this app set up: removes it from this PC (after a second click). */
export function RemoveLocalBot({ onRemoved }: { onRemoved: () => void }) {
  const [st, setSt] = useState<BotSetupStatus | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const log = useSetupLog();
  useEffect(() => {
    botSetupStatus().then(setSt, () => setSt(null));
  }, []);
  if (!st?.installed && !working) return null;
  return (
    <div className="bot-form bot-remove">
      <p className="muted">
        <b>Remove the bot from this PC.</b> Stops it and deletes its container, its saved Steam login, its settings and its list of found matches. The
        demos it saved stay in their folder, and Docker Desktop stays installed.
      </p>
      {error && <p className="bot-problem">{error}</p>}
      <div className="bot-actions">
        {confirm ? (
          <>
            <button
              className="danger"
              disabled={working}
              onClick={async () => {
                setWorking(true);
                setError(null);
                log.clear();
                try {
                  await botUninstall();
                  onRemoved();
                } catch (e) {
                  setError(String(e));
                } finally {
                  setWorking(false);
                }
              }}
            >
              {working ? "Removing…" : "Yes, remove it"}
            </button>
            <button className="ghost" disabled={working} onClick={() => setConfirm(false)}>
              Keep it
            </button>
          </>
        ) : (
          <button className="ghost" onClick={() => setConfirm(true)}>
            Remove the bot from this PC
          </button>
        )}
      </div>
      <SetupLog lines={log.lines} />
    </div>
  );
}

/** When using another bot: the bot inside the app is still set up (and starts with the app). Offer to remove it. */
export function LeftoverEmbeddedBot() {
  const [emb, setEmb] = useState<EmbeddedBotStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState(false);
  useEffect(() => {
    embeddedBotStatus().then(setEmb, () => setEmb(null));
  }, []);
  if (removed) return <p className="bot-note">Removed the bot inside the app. Your demos are still in their folder.</p>;
  if (!emb?.configured) return null;
  return (
    <div className="bot-form bot-remove">
      <p className="muted">
        <b>The bot inside this app is also set up</b>
        {emb.running ? " and running" : ""}. If it uses the same Steam account as this bot, the two keep logging each other out. Removing it deletes its
        saved Steam login, settings and match list; demos stay in their folder.
      </p>
      {error && <p className="bot-problem">{error}</p>}
      <div className="bot-actions">
        <button
          className="danger"
          onClick={async () => {
            try {
              await embeddedBotRemove();
              setRemoved(true);
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          Remove the bot inside the app
        </button>
      </div>
    </div>
  );
}
