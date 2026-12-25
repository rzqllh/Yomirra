import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReportSheet } from "../report-sheet";

vi.mock("vaul", () => ({
  Drawer: {
    Root: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    Portal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    Overlay: () => <div />,
    Content: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    Title: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
    Description: ({ children }: { children: ReactNode }) => <p>{children}</p>,
    Close: ({ children }: { children: ReactNode }) => <>{children}</>,
  },
}));

describe("ReportSheet template controls", () => {
  it("names each choice without decorative emoji, exposes selection, and labels details", () => {
    render(<ReportSheet context="chapter" open onOpenChange={vi.fn()} />);
    const image = screen.getByRole("button", { name: "Gambar tidak muncul" });
    const pages = screen.getByRole("button", { name: "Halaman hilang atau terpotong" });
    expect(image.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(image.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("textbox", { name: /Tambah detail/ })).toBeNull();
    fireEvent.click(image);
    expect(image.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("textbox", { name: /Tambah detail/ })).toBeTruthy();
    fireEvent.click(pages);
    expect(image.getAttribute("aria-pressed")).toBe("false");
    expect(pages.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pages);
    expect(pages.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("textbox", { name: /Tambah detail/ })).toBeNull();
  });
});
