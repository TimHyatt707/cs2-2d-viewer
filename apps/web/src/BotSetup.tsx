// Setting up the match bot on this computer from the desktop app: checks Docker, asks for the
// Steam Web API key and a demos folder, then builds and starts the bot (bot_setup.rs).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { botInstall, botSetupStatus, dockerInstall, dockerStart, onBotSetupLog, type BotSetupStatus } from "./demo-source/bot-setup";
import { pickFolder } from "./demo-source/desktop";
import type { BotSettings } from "./demo-source/bot";

/** Shown when the app isn't connected to a bot yet: set one up here, or connect to one elsewhere. */
export function LocalBotSetup({ onConnect, remoteForm }: { onConnect: (s: BotSettings) => void; remoteForm: ReactNode }) {
  const [st, setSt] = useState<BotSetupStatus | null>(null);
  const [mode, setMode] = useState<"choose" | "setup" | "remote">("choose");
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
  }, [refresh]);

  if (mode === "remote")
    return (
      <>
        {remoteForm}
        <button className="bot-link" onClick={() => setMode("choose")}>
          ← Back
        </button>
      </>
    );
  if (mode === "setup" && st) return <SetupWizard st={st} refresh={refresh} onConnect={onConnect} onBack={() => setMode("choose")} />;

  return (
    <div className="bot-form">
      <p className="muted">The match bot downloads your new CS2 matches by itself. Set it up on this PC, or connect to one running on another computer.</p>
      {error && <p className="bot-problem">{error}</p>}
      {st?.installed && st.token && st.address && (
        <div className="bot-found">
          <span>This app already set up a match bot on this PC.</span>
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
      <div className="bot-actions">
        <button disabled={!st} onClick={() => setMode("setup")}>
          {st?.installed ? "Set up again / change settings" : "Set up the bot on this PC"}
        </button>
        <button className="ghost" onClick={() => setMode("remote")}>
          Connect to another computer
        </button>
      </div>
    </div>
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
        The match bot runs in Docker Desktop, so Docker Desktop has to be installed, and running whenever you want new matches downloaded. It starts
        with Windows by default.
      </p>
      {!st.dockerInstalled ? (
        <div className="bot-actions">
          <button disabled={working !== null} onClick={() => run("docker", dockerInstall)}>
            {working === "docker" ? "Installing…" : "Install Docker Desktop"}
          </button>
          <span className="muted">Windows asks for permission, and may want a restart afterwards.</span>
        </div>
      ) : (
        !st.dockerRunning && (
          <div className="bot-actions">
            <button onClick={() => dockerStart().catch((e) => setError(String(e)))}>Start Docker Desktop</button>
            <span className="muted">Waiting for Docker to start. The first start can take a few minutes.</span>
          </div>
        )
      )}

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
          <label>
            Steam Web API key{st.installed ? " (leave empty to keep the current one)" : ""}
            <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="32 letters and digits" spellCheck={false} autoComplete="off" />
          </label>
          <p className="muted">
            Make one at <code>steamcommunity.com/dev/apikey</code> (any domain name works, e.g. localhost). It needs a Steam account that has spent
            $5; your main account is fine.
          </p>
          <label>
            Save demos in
            <div className="bot-inline">
              <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={st.installed ? "(keep current folder)" : st.defaultDemosFolder} spellCheck={false} />
              <button
                type="button"
                className="ghost"
                onClick={async () => {
                  const p = await pickFolder();
                  if (p) setFolder(p);
                }}
              >
                Browse
              </button>
            </div>
          </label>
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
