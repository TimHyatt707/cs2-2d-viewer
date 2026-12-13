// Setting up and running the match bot on this computer (desktop app only; see bot_setup.rs).
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface BotSetupStatus {
  dockerInstalled: boolean;
  dockerRunning: boolean;
  dir: string;
  installed: boolean;
  upToDate: boolean;
  container: string | null;
  address: string | null;
  token: string | null;
  /** A bot set up some other way (the install script): its folder, address and token. */
  otherDir: string | null;
  otherAddress: string | null;
  otherToken: string | null;
  defaultDemosFolder: string;
}

export const botSetupStatus = () => invoke<BotSetupStatus>("bot_setup_status");
/** Installs or updates the bot; empty settings keep their current values. */
export const botInstall = (apiKey: string | null, demosFolder: string | null) => invoke<void>("bot_install", { apiKey, demosFolder });
export const botStart = () => invoke<void>("bot_start");
export const botStop = () => invoke<void>("bot_stop");
export const dockerInstall = () => invoke<void>("docker_install");
export const dockerStart = () => invoke<void>("docker_start");
export const onBotSetupLog = (fn: (line: string) => void): Promise<UnlistenFn> => listen<string>("bot-setup-log", (e) => fn(e.payload));
