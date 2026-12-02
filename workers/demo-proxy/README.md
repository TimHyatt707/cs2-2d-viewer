# Demo download helper (Cloudflare Worker)

Lets people paste a demo download link (the **Download demo** link on Leetify, which points at
`http://replayNNN.valve.net/730/....dem.bz2`) instead of downloading the file first. The browser
can't fetch those links itself: they're plain http and Valve sends no CORS headers. This worker
fetches the demo and streams it back with CORS headers. It only forwards Valve and FACEIT demo
hosts, so nobody can use it as a general proxy. The free Workers plan (100,000 requests a day) is
plenty.

## Set it up (about 5 minutes, once)

1. Make a free account at <https://dash.cloudflare.com/sign-up>.
2. In the dashboard: **Compute (Workers) → Workers & Pages → Create → Start with Hello World**.
   Name it `cs2-demo-proxy` and click **Deploy**.
3. Click **Edit code**, replace everything with the contents of [`worker.js`](worker.js), and click
   **Deploy**. Copy the address it shows, like `https://cs2-demo-proxy.<you>.workers.dev`.
4. In GitHub: **Settings → Secrets and variables → Actions → Variables → New repository
   variable**. Name `DEMO_PROXY_URL`, value the address from step 3.
5. **Actions → Deploy website to GitHub Pages → Run workflow** (or push to main).

Or with the CLI: `npx wrangler deploy` in this folder.

## Check it

Open `https://cs2-demo-proxy.<you>.workers.dev/?url=https://example.com` and you should see
"This proxy only downloads demos from Valve or FACEIT".
