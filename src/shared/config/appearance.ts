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

export const motionModes = {
  active: "Aktif",
  calm: "Tenang",
} as const;

export type ThemeSurface = keyof typeof surfaces;
export type AccentPalette = keyof typeof pigments;
export type MotionMode = keyof typeof motionModes;

export function normalizeAccent(value: unknown): AccentPalette {
  return typeof value === "string" && Object.hasOwn(pigments, value) ? value as AccentPalette : "aka-shu";
}

export function normalizeMotionMode(value: unknown): MotionMode {
  return value === "calm" ? "calm" : "active";
}

// next-themes owns the existing "theme" key. Apply both axes before its body script
// runs, even if the settings envelope is corrupt or storage is unavailable.
export const appearanceBoot = `(() => {
  const root = document.documentElement;
  let theme, settings;
  try { theme = localStorage.getItem("theme"); } catch {}
  try { settings = JSON.parse(localStorage.getItem("yomirra-settings") || "{}")?.state; } catch {}
  const surface = ${JSON.stringify(Object.keys(surfaces))}.includes(theme) ? theme : "system";
  root.dataset.surface = surface;
  root.dataset.accent = ${JSON.stringify(Object.keys(pigments))}.includes(settings?.accentPalette) ? settings.accentPalette : "aka-shu";
  const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  root.dataset.motion = settings?.motionMode === "calm" || reducedMotion ? "calm" : "active";
  const dark = surface === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : surface !== "light";
  root.classList.add(dark ? "dark" : "light");
  root.style.colorScheme = dark ? "dark" : "light";
  const canvas = getComputedStyle(root).getPropertyValue("--surface-base").trim();
  const meta = document.querySelector('meta[name="theme-color"]') || document.createElement("meta");
  meta.name = "theme-color";
  meta.content = canvas || "Canvas";
  if (!meta.isConnected) document.head.append(meta);
})();`;
