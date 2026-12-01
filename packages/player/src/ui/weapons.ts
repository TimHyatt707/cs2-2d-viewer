/** Short labels for kill feed weapon names (the event uses the item's code name). */
const NAMES: Record<string, string> = {
  ak47: "AK-47", m4a1: "M4A4", m4a1_silencer: "M4A1-S", m4a1_silencer_off: "M4A1-S", awp: "AWP", ssg08: "SSG 08",
  deagle: "Deagle", glock: "Glock", usp_silencer: "USP-S", usp_silencer_off: "USP-S", hkp2000: "P2000", p250: "P250",
  elite: "Dualies", fiveseven: "Five-SeveN", tec9: "Tec-9", cz75a: "CZ75", revolver: "R8", galilar: "Galil", famas: "FAMAS",
  sg556: "SG 553", aug: "AUG", g3sg1: "G3SG1", scar20: "SCAR-20", mac10: "MAC-10", mp9: "MP9", mp7: "MP7", mp5sd: "MP5",
  ump45: "UMP", p90: "P90", bizon: "Bizon", nova: "Nova", xm1014: "XM1014", sawedoff: "Sawed-Off", mag7: "MAG-7",
  m249: "M249", negev: "Negev", hegrenade: "HE", inferno: "Fire", molotov: "Molotov", incgrenade: "Incendiary",
  flashbang: "Flash", smokegrenade: "Smoke", decoy: "Decoy", taser: "Zeus", world: "World", planted_c4: "Bomb",
};

export function weaponLabel(code: string): string {
  if (/knife|bayonet/.test(code)) return "Knife";
  return NAMES[code] ?? code.replace(/^weapon_/, "");
}
