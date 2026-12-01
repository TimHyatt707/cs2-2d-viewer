// Key for the utility symbols drawn on the map. Shapes match the renderer's grenade icons.
import type { ReactNode } from "react";
const items: { label: string; icon: ReactNode }[] = [
  { label: "HE", icon: <polygon points={star(12, 12, 10, 5, 8)} fill="#ff3b30" stroke="#05070a" strokeWidth="1.5" /> },
  { label: "Flash", icon: <polygon points="12,1 18,12 12,23 6,12" fill="#fffbe6" stroke="#05070a" strokeWidth="1.5" /> },
  {
    label: "Smoke",
    icon: (
      <>
        <circle cx="12" cy="12" r="9" fill="#8c96a3" stroke="#05070a" strokeWidth="1.5" />
        <circle cx="12" cy="12" r="4" fill="#e9eef4" />
      </>
    ),
  },
  { label: "Fire", icon: <path d="M12 1 C21 11 20 14 19 16 A7 7 0 0 1 5 16 C4 14 3 11 12 1 Z" fill="#ff8a1f" stroke="#05070a" strokeWidth="1.5" /> },
  { label: "Decoy", icon: <rect x="5" y="5" width="14" height="14" fill="#9aa4b5" stroke="#05070a" strokeWidth="1.5" /> },
];

function star(cx: number, cy: number, outer: number, inner: number, spikes: number) {
  const pts: string[] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = (i * Math.PI) / spikes - Math.PI / 2;
    pts.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
  }
  return pts.join(" ");
}

export function Legend() {
  return (
    <div className="cs2v-legend">
      {items.map((it) => (
        <span key={it.label}>
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden>{it.icon}</svg>
          {it.label}
        </span>
      ))}
    </div>
  );
}
