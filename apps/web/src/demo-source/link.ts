// Opening a demo from a pasted download link, such as the "Download demo" link on Leetify.
//
// Those links point at Valve's replay servers (http://replayNNN.valve.net/730/<id>.dem.bz2),
// which the browser can't read directly: they're plain http and send no CORS headers. So Valve
// and FACEIT links go through a tiny Cloudflare Worker (workers/demo-proxy), whose address is
// baked in at build time as VITE_DEMO_PROXY. Other links that allow cross-origin downloads are
// fetched directly.

export const DEMO_PROXY: string = (import.meta.env.VITE_DEMO_PROXY ?? "").trim();

const PROXIED_HOST = /(^replay\d+\.valve\.net$)|(^replay\d+\.wmsj\.cn$)|(\.backblazeb2\.com$)|(\.faceit-cdn\.net$)/i;

export type DownloadProgress = { received: number; total: number | null };

/** Pulls the demo URL out of whatever was pasted, or explains what to paste instead. */
export function parseDemoLink(input: string): URL {
  const text = input.trim();
  if (!text) throw new Error("Paste a demo download link first.");
  if (/^CSGO(-[A-Za-z0-9]{5}){5}$/.test(text))
    throw new Error("That's a match share code, not a download link. On Leetify, open the match and copy the Download demo link instead.");
  const found = text.match(/(https?|steam):\/\/\S+/i)?.[0] ?? (/^[\w.-]+\.\w+\//.test(text) ? `http://${text}` : null);
  if (!found) throw new Error("That doesn't look like a link. Paste the full address, starting with http.");
  let url: URL;
  try {
    url = new URL(found.replace(/[)>\].,'"]+$/, ""));
  } catch {
    throw new Error("That link isn't valid. Paste the full address, starting with http.");
  }
  if (url.protocol === "steam:")
    throw new Error("That's a Steam link that opens the game. Copy the Download demo link instead (right-click it and choose Copy link address).");
  if (/(^|\.)leetify\.com$/i.test(url.hostname))
    throw new Error("That's the Leetify match page, not the demo itself. On that page, right-click Download demo and choose Copy link address, then paste that here.");
  if (/(^|\.)faceit\.com$/i.test(url.hostname))
    throw new Error("That's the FACEIT match page. Click Watch demo there to download the file, then drop it here.");
  return url;
}

/** File name for a demo link: the last path segment, e.g. 003712345678901234567_0123456789.dem.bz2. */
export function demoNameFromUrl(url: URL): string {
  const last = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "");
  if (/\.(dem|bz2|gz|zip|cs2r)$/i.test(last)) return last;
  return `${last || "demo"}.dem`;
}

/** Downloads a demo link into a File, so it goes through the same path as a dropped file. */
export async function downloadDemo(url: URL, onProgress: (p: DownloadProgress) => void, signal?: AbortSignal): Promise<File> {
  const useProxy = PROXIED_HOST.test(url.hostname) || (url.protocol === "http:" && location.protocol === "https:");
  if (useProxy && !DEMO_PROXY)
    throw new Error("Opening Valve demo links needs the download helper, which isn't set up on this copy of the site yet. Download the demo and drop the file here instead.");
  const fetchUrl = useProxy ? `${DEMO_PROXY.replace(/\/$/, "")}/?url=${encodeURIComponent(url.toString())}` : url.toString();

  let res: Response;
  try {
    res = await fetch(fetchUrl, { signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(
      useProxy
        ? "Couldn't reach the download helper. Check your connection and try again."
        : "That site doesn't allow downloads from other websites. Download the demo and drop the file here instead.",
    );
  }
  if (!res.ok) {
    const why = useProxy ? (await res.text().catch(() => "")).slice(0, 300) : "";
    if (res.status === 404) throw new Error(why || "The demo isn't there any more. Valve deletes match demos after a few weeks.");
    throw new Error(why || `The download failed (HTTP ${res.status}).`);
  }

  const total = Number(res.headers.get("Content-Length")) || null;
  const chunks: Uint8Array[] = [];
  let received = 0;
  if (res.body) {
    const reader = res.body.getReader();
    let last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      const now = performance.now();
      if (now - last > 100) {
        onProgress({ received, total });
        last = now;
      }
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    chunks.push(buf);
    received = buf.byteLength;
  }
  onProgress({ received, total });
  if (received === 0) throw new Error("The download was empty.");
  // A fixed lastModified keeps the replay cache key stable, so the same link opens instantly next time.
  return new File(chunks as BlobPart[], demoNameFromUrl(url), { lastModified: 0 });
}
