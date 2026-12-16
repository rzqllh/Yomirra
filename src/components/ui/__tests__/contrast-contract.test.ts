import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pigments } from "@/shared/config/appearance";

function channelToLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045
    ? value / 12.92
    : Math.pow((value + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const normalized = hex.replace("#", "");
  const red = channelToLinear(Number.parseInt(normalized.slice(0, 2), 16));
  const green = channelToLinear(Number.parseInt(normalized.slice(2, 4), 16));
  const blue = channelToLinear(Number.parseInt(normalized.slice(4, 6), 16));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = luminance(foreground);
  const backgroundLuminance = luminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function token(block: string, name: string): string {
  const match = block.match(
    new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`)
  );
  if (!match?.[1]) {
    throw new Error(`Missing hex token --${name}`);
  }
  return match[1];
}

describe("design-token contrast", () => {
  const css = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(web)/globals.css"),
    "utf-8"
  ).replace(/\r\n/g, "\n");
  const darkBlock = css.match(/:root, \.dark \{([\s\S]*?)\n  \}/)?.[1] ?? "";
  const lightBlock = css.match(/\.light \{([\s\S]*?)\n  \}/)?.[1] ?? "";
  const oledBlock = css.match(/html\[data-surface="oled"\] \{([\s\S]*?)\n  \}/)?.[1] ?? "";

  it.each([
    ["dark accent button", darkBlock, "accent-fill", "accent-on-fill"],
    ["dark muted metadata", darkBlock, "text-muted", "surface-base"],
    ["dark secondary metadata", darkBlock, "text-secondary", "surface-base"],
    ["dark muted raised", darkBlock, "text-muted", "surface-raised"],
    ["dark selected chip", darkBlock, "color-accent", "color-accent-dim"],
    ["dark success status", darkBlock, "status-success-fg", "status-success-bg"],
    ["dark warning status", darkBlock, "status-warning-fg", "status-warning-bg"],
    ["dark error status", darkBlock, "status-error-fg", "status-error-bg"],
    ["dark info status", darkBlock, "status-info-fg", "status-info-bg"],
    ["dark hazard button text", darkBlock, "danger-text", "danger-paper"],
    ["dark notice info", darkBlock, "info-text", "info-paper"],
    ["dark notice warn", darkBlock, "warn-text", "warn-paper"],
    ["dark hover accent on-accent", darkBlock, "accent-fill-hover", "accent-on-fill"],
    ["dark hover surface primary", darkBlock, "text-primary", "surface-hover"],
    ["dark hover surface muted", darkBlock, "text-muted", "surface-hover"],
    ["dark accent text on hover surface", darkBlock, "color-accent", "surface-hover"],
    ["dark hover accent text on hover surface", darkBlock, "color-accent-hover", "surface-hover"],
    ["oled muted metadata", oledBlock, "text-muted", "surface-base"],
    ["oled secondary metadata", oledBlock, "text-secondary", "surface-base"],
    ["oled hover surface primary", oledBlock, "text-primary", "surface-hover"],
    ["oled hover surface muted", oledBlock, "text-muted", "surface-hover"],
    ["oled hazard button text", oledBlock, "danger-text", "danger-paper"],
    ["oled notice info", oledBlock, "info-text", "info-paper"],
    ["oled notice warn", oledBlock, "warn-text", "warn-paper"],
    ["light accent button", lightBlock, "accent-fill", "accent-on-fill"],
    ["light muted metadata", lightBlock, "text-muted", "surface-base"],
    ["light secondary metadata", lightBlock, "text-secondary", "surface-base"],
    ["light muted raised", lightBlock, "text-muted", "surface-raised"],
    ["light selected chip", lightBlock, "color-accent", "color-accent-dim"],
    ["light success status", lightBlock, "status-success-fg", "status-success-bg"],
    ["light warning status", lightBlock, "status-warning-fg", "status-warning-bg"],
    ["light error status", lightBlock, "status-error-fg", "status-error-bg"],
    ["light info status", lightBlock, "status-info-fg", "status-info-bg"],
    ["light hazard button text", lightBlock, "danger-text", "danger-paper"],
    ["light notice info", lightBlock, "info-text", "info-paper"],
    ["light notice warn", lightBlock, "warn-text", "warn-paper"],
    ["light hover surface primary", lightBlock, "text-primary", "surface-hover"],
    ["light hover surface muted", lightBlock, "text-muted", "surface-hover"],
    ["light accent text on hover surface", lightBlock, "color-accent", "surface-hover"],
  ])("%s remains at least 4.5:1", (_label, block, foreground, background) => {
    expect(
      contrastRatio(token(block, foreground), token(block, background))
    ).toBeGreaterThanOrEqual(4.5);
  });

  it.each(Object.keys(pigments))("%s keeps ink and filled labels readable across all surfaces", (accent) => {
    const recipe = css.split(`[data-accent="${accent}"]`)[1].split("}")[0];
    for (const paper of [lightBlock, darkBlock, oledBlock]) {
      const day = paper === lightBlock;
      const ink = token(recipe, day ? "ink-day" : "ink-night");
      const fill = token(recipe, day ? "fill-day" : "fill-night");
      const label = token(recipe, day ? "on-fill-day" : "on-fill-night");
      if (accent === "kitsune-gold") expect(label.toUpperCase()).toBe("#16161B");
      expect(contrastRatio(label, fill)).toBeGreaterThanOrEqual(4.5);
      for (const role of ["base", "raised", "overlay", "muted", "hover"]) {
        const bg = token(paper, "surface-" + role);
        expect(contrastRatio(ink, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps disabled buttons semantically disabled instead of relying on color alone", () => {
    const buttonSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/ui/button.tsx"),
      "utf-8"
    );

    expect(buttonSource).toContain("disabled={isDisabled}");
    expect(buttonSource).toContain("aria-disabled={isDisabled || undefined}");
    expect(buttonSource).toContain("disabled:opacity-40");
  });

  it("maintains a strictly monotonic squircle radius hierarchy in @theme (AUD-07)", () => {
    const parsePx = (tokenName: string) => {
      const match = css.match(new RegExp(`--${tokenName}:\\s*(\\d+)px;`));
      if (!match) throw new Error(`Missing token --${tokenName}`);
      return Number.parseInt(match[1], 10);
    };

    const xs = parsePx("radius-xs");
    const sm = parsePx("radius-sm");
    const md = parsePx("radius-md");
    const lg = parsePx("radius-lg");
    const xl = parsePx("radius-xl");
    const r2xl = parsePx("radius-2xl");
    const r3xl = parsePx("radius-3xl");

    expect(xs).toBeLessThan(sm);
    expect(sm).toBeLessThan(md);
    expect(md).toBeLessThan(lg);
    expect(lg).toBeLessThan(xl);
    expect(xl).toBeLessThan(r2xl);
    expect(r2xl).toBeLessThan(r3xl);

    // Verify concrete standard values
    expect({ xs, sm, md, lg, xl, r2xl, r3xl }).toEqual({
      xs: 6,
      sm: 10,
      md: 14,
      lg: 18,
      xl: 22,
      r2xl: 28,
      r3xl: 32,
    });
  });

  it("enforces robust toast positioning and close-button isolation (AUD-11)", () => {
    expect(css).toContain('[data-sonner-toast][data-styled="true"]');
    expect(css).toContain("align-items: flex-start !important;");
    expect(css).toContain("position: absolute !important;\n  top: 10px !important;\n  right: 10px !important;");
    expect(css).toContain("overflow-wrap: anywhere !important;\n  word-break: break-word !important;");
  });
});
