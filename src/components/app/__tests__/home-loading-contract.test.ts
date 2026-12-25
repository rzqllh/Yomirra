import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), "utf-8");

describe("Home loading geometry contract", () => {
  it("shares one Home shell across the route fallback and resolved feed", () => {
    const layout = read("src/app/(web)/(home)/layout.tsx");
    const routeLoading = read("src/app/(web)/(home)/loading.tsx");
    const page = read("src/app/(web)/(home)/page.tsx");

    expect(fs.existsSync(path.resolve(process.cwd(), "src/app/(web)/loading.tsx"))).toBe(false);
    expect(layout).toContain("<HomeView>{children}</HomeView>");
    expect(routeLoading).not.toContain("HomeView");
    expect(routeLoading).toContain("<HomeCatalogFallback />");
    expect(page).not.toContain("HomeView");
    expect(page).toContain("<UnifiedFeed");
  });

  it("matches final Home section order and includes recently updated geometry", () => {
    const skeleton = read("src/features/home/components/source-feed-skeleton.tsx");
    const hero = skeleton.indexOf('data-home-loading-section="hero"');
    const spotlight = skeleton.indexOf(
      'data-home-loading-section="spotlight-ranking"'
    );
    const continueReading = skeleton.indexOf(
      'data-home-loading-section="continue-reading"'
    );
    const recentlyUpdated = skeleton.indexOf(
      'data-home-loading-section="recently-updated"'
    );

    expect(hero).toBeGreaterThan(-1);
    expect(continueReading).toBeGreaterThan(hero);
    expect(spotlight).toBeGreaterThan(continueReading);
    expect(recentlyUpdated).toBeGreaterThan(spotlight);
  });

  it("renders the usable Hero instead of an artwork placeholder", () => {
    const skeleton = read("src/features/home/components/source-feed-skeleton.tsx");
    const hero = read("src/features/home/components/home-hero.tsx");

    expect(skeleton).toContain("<HomeHero candidates={[]} loadingFallback />");
    expect(hero).not.toContain("animate-pulse");
    expect(hero).toContain("Mau baca apa hari ini?");
  });
});
