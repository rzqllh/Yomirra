export const surfaces = {
  system: "Ikuti Sistem",
  light: "Washi Paper",
  dark: "Sumi Ink",
  oled: "OLED Ink",
} as const;

export const pigments = {
  "aka-shu": "Aka Shu",
  "kitsune-gold": "Kitsune Gold",
  "ai-indigo": "Ai Indigo",
  "matcha-rikyu": "Matcha Rikyu",
  "sumire-iris": "Sumire Iris",
} as const;

export type ThemeSurface = keyof typeof surfaces;
export type AccentPalette = keyof typeof pigments;

export function normalizeAccent(value: unknown): AccentPalette {
  return typeof value === "string" && Object.hasOwn(pigments, value) ? value as AccentPalette : "aka-shu";
}

// next-themes owns the existing "theme" key. Apply both axes before its body script
// runs, even if the settings envelope is corrupt or storage is unavailable.
export const appearanceBoot = `(() => {
  const root = document.documentElement;
  let theme, accent;
  try { theme = localStorage.getItem("theme"); } catch {}
  try { accent = JSON.parse(localStorage.getItem("yomirra-settings"))?.state?.accentPalette; } catch {}
  const surface = ${JSON.stringify(Object.keys(surfaces))}.includes(theme) ? theme : "system";
  root.dataset.surface = surface;
  root.dataset.accent = ${JSON.stringify(Object.keys(pigments))}.includes(accent) ? accent : "aka-shu";
  const dark = surface === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : surface !== "light";
  root.classList.add(dark ? "dark" : "light");
  root.style.colorScheme = dark ? "dark" : "light";
  const canvas = getComputedStyle(root).getPropertyValue("--surface-base").trim();
  const meta = document.querySelector('meta[name="theme-color"]') || document.createElement("meta");
  meta.name = "theme-color";
  meta.content = canvas || "Canvas";
  if (!meta.isConnected) document.head.append(meta);
})();`;
