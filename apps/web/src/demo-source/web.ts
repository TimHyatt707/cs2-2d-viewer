import { unzipSync, gunzipSync } from "fflate";
import type { DemoFile } from "./types";

export const ACCEPT = ".dem,.bz2,.gz,.zip";
export const DEFAULT_DEMO_FOLDER = "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo";

/** Reads a dropped or picked file, unpacking .dem.gz, .dem.bz2 and .zip archives. */
export async function readDemoFile(file: File): Promise<DemoFile> {
  const name = file.name;
  const lower = name.toLowerCase();
  const raw = new Uint8Array(await file.arrayBuffer());
  if (lower.endsWith(".zip")) {
    const files = unzipSync(raw, { filter: (f) => f.name.toLowerCase().endsWith(".dem") });
    const [inner, data] = Object.entries(files)[0] ?? [];
    if (!inner || !data) throw new Error("The zip file has no .dem inside.");
    return { name: inner.split("/").pop()!, bytes: toBuffer(data) };
  }
  if (lower.endsWith(".gz")) return { name: name.slice(0, -3), bytes: toBuffer(gunzipSync(raw)) };
  if (lower.endsWith(".bz2")) {
    if (!(raw[0] === 0x42 && raw[1] === 0x5a && raw[2] === 0x68)) throw new Error(`${name} isn't a valid .bz2 file.`);
    return { name: name.slice(0, -4), bytes: raw.buffer, compression: "bz2" };
  }
  if (!isDemo(raw)) throw new Error(`${name} doesn't look like a CS2 demo.`);
  return { name, bytes: raw.buffer };
}

function isDemo(b: Uint8Array) {
  // CS2 demos start with "PBDEMS2\0".
  return b.length > 8 && String.fromCharCode(...b.subarray(0, 7)) === "PBDEMS2";
}

function toBuffer(u: Uint8Array): ArrayBuffer {
  return u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? (u.buffer as ArrayBuffer) : (u.slice().buffer as ArrayBuffer);
}

export function pickFromDataTransfer(dt: DataTransfer): File[] {
  return [...dt.files].filter((f) => /\.(dem|bz2|gz|zip)$/i.test(f.name));
}
