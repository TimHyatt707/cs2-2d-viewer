(() => {
  if (window !== top || location.origin !== "https://steamcommunity.com" || !/\/gcpd\/730\/?$/.test(location.pathname)) return;
  let running = false;
  window.cs2Scan = async () => {
    if (running) return;
    running = true;
    try {
      const matches = new Map();
      for (const tab of ["matchhistorypremier", "matchhistorycompetitivepermap", "matchhistorycompetitive", "matchhistorywingman"]) {
        try {
          const response = await fetch(location.pathname + "?tab=" + tab, { cache: "no-store" });
          if (!response.ok) break;
          const page = new DOMParser().parseFromString(await response.text(), "text/html");
          for (const link of page.querySelectorAll("a[href]")) {
            const m = link.href.match(/^https?:\/\/replay\d+\.valve\.net\/730\/(\d+)[\d_]*\.dem\.bz2$/i);
            if (m) matches.set(m[1], link.href);
          }
        } catch { /* A missing tab should not prevent importing the others. */ }
      }
      const signal = new URL("https://cs2v.invalid/");
      for (const id of [...matches.keys()].sort((a,b) => b.length-a.length || b.localeCompare(a)).slice(0,5)) {
        signal.searchParams.append("replay", matches.get(id));
      }
      location.assign(signal.href); // Cancelled by the native navigation handler.
    } finally { running = false; }
  };
  addEventListener("load", window.cs2Scan);
  setInterval(window.cs2Scan, 15 * 60 * 1000);
})();
