// Folder scan with the File System Access API (Chrome and Edge). Chrome refuses Program Files,
// so this only works when the Steam library is elsewhere (e.g. D:\SteamLibrary).
import { getKV, setKV } from "../storage";

export interface FolderDemo {
  name: string;
  size: number;
  modified: number;
  handle: FileSystemFileHandle;
}

type DirHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemHandle>;
  queryPermission(o: { mode: "read" }): Promise<PermissionState>;
  requestPermission(o: { mode: "read" }): Promise<PermissionState>;
};

/** True where a demo folder panel can be shown. The Windows app shows its own scanner in that spot. */
export const folderPickerSupported = () => typeof window !== "undefined" && ("showDirectoryPicker" in window || "__TAURI_INTERNALS__" in window);

export async function savedFolder(): Promise<DirHandle | undefined> {
  return getKV<DirHandle>("demoFolder");
}

export async function pickFolder(): Promise<DirHandle> {
  const picker = (window as unknown as { showDirectoryPicker: (o: object) => Promise<DirHandle> }).showDirectoryPicker;
  const dir = await picker({ id: "cs2-demos", mode: "read" });
  await setKV("demoFolder", dir);
  return dir;
}

/** Asks again for read access to a remembered folder (needs a click). */
export async function ensurePermission(dir: DirHandle): Promise<boolean> {
  if ((await dir.queryPermission({ mode: "read" })) === "granted") return true;
  return (await dir.requestPermission({ mode: "read" })) === "granted";
}

/** Lists .dem files in the folder and its replays/ subfolder, newest first. */
export async function scanFolder(dir: DirHandle): Promise<FolderDemo[]> {
  const out: FolderDemo[] = [];
  const walk = async (d: DirHandle, depth: number) => {
    for await (const h of d.values()) {
      if (h.kind === "file" && /\.dem(\.bz2|\.gz)?$/i.test(h.name)) {
        const f = await (h as FileSystemFileHandle).getFile();
        out.push({ name: h.name, size: f.size, modified: f.lastModified, handle: h as FileSystemFileHandle });
      } else if (h.kind === "directory" && depth === 0 && h.name.toLowerCase() === "replays") {
        await walk(h as DirHandle, 1);
      }
    }
  };
  await walk(dir, 0);
  return out.sort((a, b) => b.modified - a.modified);
}
