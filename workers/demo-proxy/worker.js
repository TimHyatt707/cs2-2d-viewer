// Cloudflare Worker that lets the viewer download demos from Valve's replay servers.
//
// Browsers can't fetch replayNNN.valve.net directly: those links are plain http (blocked on an
// https page) and the servers send no CORS headers. This worker fetches the file and streams it
// back with CORS headers. It only forwards to demo hosts, so it can't be used as an open proxy.
//
// Deploy: paste this file into a new Worker in the Cloudflare dashboard (see README.md here).
// Usage:  GET https://<worker>.workers.dev/?url=<demo link>

const ALLOWED_HOSTS = [
  /^replay\d+\.valve\.net$/i, // CS2 matchmaking / Premier demos (what Leetify links to)
  /^replay\d+\.wmsj\.cn$/i, // Perfect World (China) replay servers
  /\.backblazeb2\.com$/i, // FACEIT demo storage
  /^demos?[-.].*\.faceit-cdn\.net$/i,
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Expose-Headers": "Content-Length, Content-Type",
};

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (request.method !== "GET" && request.method !== "HEAD") return text(405, "Only GET is supported.");

    const target = new URL(request.url).searchParams.get("url");
    if (!target) return text(400, "Add ?url=<demo link>.");
    let url;
    try {
      url = new URL(target);
    } catch {
      return text(400, "That isn't a valid link.");
    }
    if (!/^https?:$/.test(url.protocol) || !ALLOWED_HOSTS.some((re) => re.test(url.hostname))) {
      return text(403, `This proxy only downloads demos from Valve or FACEIT, not ${url.hostname}.`);
    }

    const upstream = await fetch(url.toString(), { method: request.method, redirect: "follow" });
    if (!upstream.ok) {
      const why = upstream.status === 404 ? "The demo isn't on Valve's server any more (they're deleted after a few weeks)." : `The demo server answered HTTP ${upstream.status}.`;
      return text(upstream.status, why);
    }
    const headers = new Headers(CORS);
    for (const h of ["Content-Length", "Content-Type", "Last-Modified"]) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    headers.set("Cache-Control", "public, max-age=86400");
    return new Response(upstream.body, { status: 200, headers });
  },
};

function text(status, body) {
  return new Response(body, { status, headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
}
