import React from "react";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { ReaderImage } from "../reader-image";

// Mock next/image to manually trigger error and load
vi.mock("next/image", () => ({
  default: ({ unoptimized, priority, ...props }: React.ComponentProps<"img"> & {
    unoptimized?: boolean;
    priority?: boolean;
  }) => {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- Simulate next/image load and error events.
      <img
        alt=""
        {...props}
        data-unoptimized={unoptimized ? "true" : "false"}
        data-priority={priority ? "true" : "false"}
      />
    );
  },
}));

describe("ReaderImage - Failure Recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const defaultProps = {
    pageIndex: 0,
    pageUrl: "http://example.com/test.jpg",
    isWebtoon: true,
    dataSaver: false,
    isAllowedToLoad: true,
    onLoadComplete: vi.fn(),
    onError: vi.fn(),
  };

  it("should attempt to retry 3 times before rendering error state", () => {
    render(<ReaderImage {...defaultProps} />);
    const img = screen.getByRole("img");
    
    // Attempt 1 (0 -> 1)
    fireEvent.error(img);
    act(() => {
      vi.advanceTimersByTime(2000); // 1000 + jitter
    });
    
    // Attempt 2 (1 -> 2)
    fireEvent.error(screen.getByRole("img"));
    act(() => {
      vi.advanceTimersByTime(3500); // 2500 + jitter
    });

    // Attempt 3 (2 -> 3)
    fireEvent.error(screen.getByRole("img"));
    act(() => {
      vi.advanceTimersByTime(6000); // 5000 + jitter
    });

    // Final failure - should render PageImageError
    fireEvent.error(screen.getByRole("img"));
    
    expect(screen.getByText(/Halaman 1 gagal dimuat/i)).toBeTruthy();
    expect(defaultProps.onError).toHaveBeenCalledWith(0);
  });

  it("should attempt URL re-resolution when onRefreshUrl is provided after 3 retries", async () => {
    const freshUrl = "http://example.com/fresh-url.jpg";
    const onRefreshUrl = vi.fn().mockResolvedValue(freshUrl);

    render(
      <ReaderImage
        {...defaultProps}
        onRefreshUrl={onRefreshUrl}
      />
    );

    // 3 retries
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(2000); });
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(3500); });
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(6000); });

    // 4th error triggers onRefreshUrl
    vi.useRealTimers();
    await act(async () => {
      fireEvent.error(screen.getByRole("img"));
    });

    expect(onRefreshUrl).toHaveBeenCalledWith(0);
    // Should update the image src to freshUrl
    expect(screen.getByRole("img").getAttribute("src")).toContain("fresh-url.jpg");
    // Not in error state yet
    expect(screen.queryByText(/Halaman 1 gagal dimuat/i)).toBeNull();
  });

  it("should attempt proxy fallback when fallbackProxyUrl is provided", () => {
    const fallbackProxyUrl = "/api/proxy/image?url=http%3A%2F%2Fexample.com%2Ftest.jpg&sig=abc";

    render(
      <ReaderImage
        {...defaultProps}
        fallbackProxyUrl={fallbackProxyUrl}
      />
    );

    // 3 retries
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(2000); });
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(3500); });
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(6000); });

    // 4th error switches to proxy fallback
    act(() => {
      fireEvent.error(screen.getByRole("img"));
    });

    expect(screen.getByRole("img").getAttribute("src")).toContain("/api/proxy/image");
    expect(screen.queryByText(/Halaman 1 gagal dimuat/i)).toBeNull();
  });

  it("should reset recovery state when user clicks retry in error banner", () => {
    render(<ReaderImage {...defaultProps} />);

    // Trigger all retries to reach error state
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(2000); });
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(3500); });
    fireEvent.error(screen.getByRole("img"));
    act(() => { vi.advanceTimersByTime(6000); });
    fireEvent.error(screen.getByRole("img"));

    expect(screen.getByText(/Halaman 1 gagal dimuat/i)).toBeTruthy();

    // Click "Coba Lagi"
    const retryBtn = screen.getByRole("button", { name: /Coba Lagi/i });
    fireEvent.click(retryBtn);

    // Error state cleared, image component rendered again
    expect(screen.queryByText(/Halaman 1 gagal dimuat/i)).toBeNull();
    expect(screen.getByRole("img")).toBeTruthy();
  });

  it("should bypass image optimizer on error when dataSaver is enabled to prevent remote whitelist crash", async () => {
    const { container } = render(
      <ReaderImage
        {...defaultProps}
        pageUrl="https://unwhitelisted-cdn.com/chapter-1/page-1.jpg"
        dataSaver={true}
      />
    );

    const initialImg = container.querySelector("img");
    expect(initialImg?.getAttribute("data-unoptimized")).toBe("false");

    // Optimizer throws error (e.g. 400 Bad Request hostname not configured)
    act(() => {
      fireEvent.error(initialImg!);
    });

    // Should immediately re-render with unoptimized=true
    const bypassedImg = container.querySelector("img");
    expect(bypassedImg?.getAttribute("data-unoptimized")).toBe("true");
    expect(screen.queryByText(/Halaman 1 gagal dimuat/i)).toBeNull();
  });

  it("waits for decode before revealing a loaded page", async () => {
    let resolveDecode: (() => void) | undefined;
    const onLoadComplete = vi.fn();

    const { container } = render(
      <ReaderImage
        {...defaultProps}
        onLoadComplete={onLoadComplete}
        isAllowedToReveal={true}
      />
    );

    const img = screen.getByRole("img") as HTMLImageElement;
    Object.defineProperty(img, "naturalWidth", { configurable: true, value: 800 });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: 1200 });
    Object.defineProperty(img, "decode", {
      configurable: true,
      value: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveDecode = resolve;
          })
      ),
    });

    vi.useRealTimers();
    fireEvent.load(img);
    expect(onLoadComplete).not.toHaveBeenCalled();
    expect(container.querySelector("[data-page-index='0']")?.getAttribute("data-load-state")).toBe("loading");

    await act(async () => {
      resolveDecode?.();
    });

    expect(onLoadComplete).toHaveBeenCalledWith(0);
    expect(container.querySelector("[data-page-index='0']")?.getAttribute("data-load-state")).toBe("decoded");
  });

  it("ignores a stale decode completion after the page job changes", async () => {
    let resolveOldDecode: (() => void) | undefined;
    const onLoadComplete = vi.fn();

    const { rerender } = render(
      <ReaderImage
        {...defaultProps}
        pageUrl="http://example.com/old.jpg"
        onLoadComplete={onLoadComplete}
      />
    );

    const oldImg = screen.getByRole("img") as HTMLImageElement;
    Object.defineProperty(oldImg, "naturalWidth", { configurable: true, value: 800 });
    Object.defineProperty(oldImg, "naturalHeight", { configurable: true, value: 1200 });
    Object.defineProperty(oldImg, "decode", {
      configurable: true,
      value: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveOldDecode = resolve;
          })
      ),
    });

    fireEvent.load(oldImg);

    rerender(
      <ReaderImage
        {...defaultProps}
        pageUrl="http://example.com/new.jpg"
        onLoadComplete={onLoadComplete}
      />
    );

    act(() => {
      resolveOldDecode?.();
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onLoadComplete).not.toHaveBeenCalled();
    expect(screen.getByRole("img").getAttribute("src")).toContain("new.jpg");
  });

  it("reserves vertical geometry and applies the decoded height without an intermediate size", async () => {
    const { container } = render(
      <ReaderImage
        {...defaultProps}
        isWebtoon={true}
        pageWidth={1600}
        pageHeight={2400}
      />
    );

    const page = container.querySelector("[data-page-index='0']") as HTMLElement;
    expect(Number.parseFloat(page.style.aspectRatio)).toBeCloseTo(1600 / 2400);
    expect(page.style.minHeight).toBe("auto");

    const img = screen.getByRole("img");
    expect(img.getAttribute("width")).toBe("1600");
    expect(img.getAttribute("height")).toBe("2400");
    Object.defineProperty(img, "naturalWidth", { configurable: true, value: 100 });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: 1400 });
    await act(async () => { fireEvent.load(img); });
    expect(page.dataset.loadState).toBe("decoded");
    expect(Number.parseFloat(page.style.aspectRatio)).toBeCloseTo(100 / 1400);
    expect(page.style.transition).not.toContain("aspect-ratio");
  });

  it("falls back from a missing offline page to the network URL without failing the job", () => {
    render(
      <ReaderImage
        {...defaultProps}
        offlineUrl="blob:offline-page"
      />
    );

    expect(screen.getByRole("img").getAttribute("src")).toBe("blob:offline-page");

    act(() => {
      fireEvent.error(screen.getByRole("img"));
    });

    expect(screen.getByRole("img").getAttribute("src")).toContain("http://example.com/test.jpg");
    expect(screen.queryByText(/Halaman 1 gagal dimuat/i)).toBeNull();
  });

  it("cancels a pending retry when the image job unmounts", () => {
    const onError = vi.fn();
    const { unmount } = render(
      <ReaderImage
        {...defaultProps}
        onError={onError}
      />
    );
    fireEvent.error(screen.getByRole("img"));
    unmount();

    act(() => {
      vi.runAllTimers();
    });

    expect(onError).not.toHaveBeenCalled();
  });

  it("keeps other decoded pages available when one page fails offline", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const refreshUrl = vi.fn();
    const onFailed = vi.fn();

    render(
      <div>
        <ReaderImage
          {...defaultProps}
          onRefreshUrl={refreshUrl}
          onPermanentFailure={onFailed}
        />
        <ReaderImage
          {...defaultProps}
          pageIndex={1}
          pageUrl="http://example.com/page-2.jpg"
        />
      </div>
    );

    fireEvent.error(screen.getByRole("img", { name: "Page 1" }));

    expect(screen.getByText("Halaman 1 gagal dimuat")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Page 2" })).toBeTruthy();
    expect(onFailed).toHaveBeenCalledWith(0);

    act(() => { vi.runAllTimers(); });
    expect(refreshUrl).not.toHaveBeenCalled();
    expect(defaultProps.onError).toHaveBeenCalledWith(0);
  });

  it("retries only the failed page after connectivity returns", () => {
    const online = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    render(
      <div>
        <ReaderImage {...defaultProps} />
        <ReaderImage {...defaultProps} pageIndex={1} pageUrl="http://example.com/page-2.jpg" />
      </div>
    );
    fireEvent.error(screen.getByRole("img", { name: "Page 1" }));
    const unaffectedPage = screen.getByRole("img", { name: "Page 2" });

    online.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: /Coba lagi/i }));

    expect(screen.getByRole("img", { name: "Page 1" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Page 2" })).toBe(unaffectedPage);
  });

  it("sets unoptimized=true and skips bypassOptimizer for /api/proxy/image URLs even when dataSaver is enabled", () => {
    const proxyUrl = "/api/proxy/image?url=https%3A%2F%2Fcdn.example.com%2Fpage-1.jpg&sig=abc";
    const { container } = render(
      <ReaderImage
        {...defaultProps}
        pageUrl={proxyUrl}
        dataSaver={true}
      />
    );

    const img = container.querySelector("img")!;
    expect(img.getAttribute("data-unoptimized")).toBe("true");
    expect(img.getAttribute("src")).toBe(proxyUrl);

    // First error should schedule retry 1 directly instead of flipping bypassOptimizer
    fireEvent.error(img);
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(container.querySelector("img")?.getAttribute("src")).toContain("retry=1");
    expect(container.querySelector("img")?.getAttribute("data-unoptimized")).toBe("true");
  });

});
