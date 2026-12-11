import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { MangaCover } from "../manga-cover";
import { afterEach, describe, it, expect, vi } from "vitest";
import { useCoverCacheStore } from "@/shared/store/cover-cache-store";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";

afterEach(() => {
  useCoverCacheStore.setState({ resolutions: {} });
  vi.restoreAllMocks();
});

describe("MangaCover", () => {
  it("renders valid cover image with correct attributes", () => {
    render(
      <MangaCover
        src="https://example.com/cover.jpg"
        alt="Solo Leveling"
        className="custom-container"
        imageClassName="custom-image"
      />
    );

    const img = screen.getByRole("img", { name: "Solo Leveling" });
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("https://example.com/cover.jpg");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("decoding")).toBe("async");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(img.className).toContain("custom-image");
  });

  it("uses eager loading when priority is true", () => {
    render(
      <MangaCover
        src="https://example.com/cover.jpg"
        alt="Tower of God"
        priority={true}
      />
    );

    const img = screen.getByRole("img", { name: "Tower of God" });
    expect(img.getAttribute("loading")).toBe("eager");
  });

  it("falls back to ImageBroken icon when onError triggers", () => {
    render(
      <MangaCover
        src="https://example.com/broken-cover.jpg"
        alt="Broken Manga"
        fallbackTitle="Broken Manga"
      />
    );

    const img = screen.getByRole("img", { name: "Broken Manga" });
    fireEvent.error(img);

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("Broken Manga")).not.toBeNull();
  });

  it("explains a missing cover with a readable title", () => {
    const title = "Surviving as a Fourth-Class Extra in a Story I Never Finished";
    render(<MangaCover src="" alt={title} fallbackTitle={title} />);
    expect(screen.getByText("Sampul tidak tersedia")).not.toBeNull();
    expect(screen.getByText(title).className).toContain("wrap-anywhere");
    expect(screen.getByText(title).className).not.toContain("line-clamp");
  });

  it("loads a new cover URL after a provider image fails", () => {
    const { rerender } = render(<MangaCover src="https://uploads.mangadex.org/old.jpg" alt="Manga" />);
    fireEvent.error(screen.getByRole("img", { name: "Manga" }));
    expect(screen.queryByRole("img", { name: "Manga" })).toBeNull();

    rerender(<MangaCover src="https://uploads.mangadex.org/new.jpg" alt="Manga" />);
    expect(screen.getByRole("img", { name: "Manga" }).getAttribute("src")).toContain("new.jpg");
  });

  it("tries the MangaDex original before asking for the signed fallback", async () => {
    const original = "https://uploads.mangadex.org/covers/manga-id/cover-id.png";
    const thumbnail = `${original}.512.jpg`;
    const proxy = `/api/proxy/image?v=${IMAGE_PROXY_VERSION}&url=${encodeURIComponent(original)}&sig=${"a".repeat(64)}`;
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ data: { coverUrl: thumbnail, coverProxyUrl: proxy } })
    );
    render(<MangaCover src={thumbnail} sourceId="mangadex" mangaId="manga-id" alt="Manga" />);

    fireEvent.error(screen.getByRole("img", { name: "Manga" }));
    expect(screen.getByRole("img", { name: "Manga" }).getAttribute("src")).toBe(original);
    expect(request).not.toHaveBeenCalled();
    fireEvent.error(screen.getByRole("img", { name: "Manga" }));
    expect((await screen.findByRole("img", { name: "Manga" })).getAttribute("src")).toBe(proxy);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/api/sources/mangadex/manga/manga-id?coverFallback=1", expect.any(Object));
    fireEvent.error(screen.getByRole("img", { name: "Manga" }));
    expect(screen.getByText("Sampul tidak tersedia")).not.toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("renders broken fallback directly when src is missing", () => {
    render(<MangaCover alt="No Cover Manga" fallbackTitle="No Cover Manga" />);

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("No Cover Manga")).not.toBeNull();
  });

  it("uses a fresh provider cover before a previously recovered URL", () => {
    const original = "https://images.example.com/fresh.jpg";
    const cached = "https://images.example.com/recovered.jpg";
    useCoverCacheStore.getState().setResolvedCover("source", "manga", cached);
    render(<MangaCover src={original} sourceId="source" mangaId="manga" alt="Manga" />);

    expect(screen.getByRole("img", { name: "Manga" }).getAttribute("src")).toBe(original);
    fireEvent.error(screen.getByRole("img", { name: "Manga" }));
    expect(screen.getByRole("img", { name: "Manga" }).getAttribute("src")).toBe(cached);
  });

  it("shows an unavailable-cover message when no visible fallback title was supplied", () => {
    render(<MangaCover alt="Manga" />);
    expect(screen.getByText("Sampul tidak tersedia")).not.toBeNull();
  });

  it("recovers a missing priority cover from the title provider", async () => {
    const coverUrl = "https://images.example.com/recovered.jpg";
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { coverUrl } }),
    } as Response);
    render(<MangaCover sourceId="source" mangaId="missing-cover" alt="Manga" priority />);

    expect((await screen.findByRole("img", { name: "Manga" })).getAttribute("src")).toBe(coverUrl);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
