// The Windows app's demo source (Tauri). Rust finds CS2's folders in every Steam library, lists the
// demos in them, reads them, and emits "demos-changed" when files appear, grow or go away.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

export interface DemoFolder {
  /** CS2's game\csgo folder (demos are in it and its replays subfolder). */
  path: string;
  library: string;
}

export interface LocalDemo {
  path: string;
  name: string;
  size: number;
  modified: number;
  map: string | null;
}

/** True inside the desktop app. */
export const isDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const findDemoFolders = () => invoke<DemoFolder[]>("demo_folders");
export const listDemos = (folders: string[]) => invoke<LocalDemo[]>("list_demos", { folders });
export const watchFolders = (folders: string[]) => invoke<void>("watch_folders", { folders });
export const onDemosChanged = (fn: () => void): Promise<UnlistenFn> => listen("demos-changed", fn);

/** Reads a demo into a File, so it goes through the same unpacking and replay cache as a dropped one. */
export async function readLocalDemo(d: LocalDemo): Promise<File> {
  const bytes = await invoke<ArrayBuffer>("read_demo", { path: d.path });
  return new File([bytes], d.name, { lastModified: d.modified });
}

export async function pickFolder(): Promise<string | null> {
  const picked = await openDialog({ directory: true, title: "Choose a folder with CS2 demos" });
  return typeof picked === "string" ? picked : null;
}

const EXTRA_KEY = "cs2v.extraFolders";

/** Folders the user added by hand (demos saved somewhere other than CS2's folder). */
export function extraFolders(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(EXTRA_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function setExtraFolders(folders: string[]) {
  try {
    localStorage.setItem(EXTRA_KEY, JSON.stringify(folders));
  } catch {
    /* ignore */
  }
}

const HIDDEN_KEY = "cs2v.hiddenFolders";

/** Folders the app found by itself (CS2's replay folders) that the user chose not to scan. */
export function hiddenFolders(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function setHiddenFolders(folders: string[]) {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(folders));
  } catch {
    /* ignore */
  }
}
