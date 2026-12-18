import Link from "next/link";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ErrorState } from "../error-state";

describe("ErrorState", () => {
  it("renders an alert with retry and next action controls", () => {
    const onRetry = vi.fn();

    render(
      <ErrorState
        title="Gagal memuat"
        description="Coba lagi beberapa saat lagi."
        onRetry={onRetry}
        action={
          <Link href="/sources" className="min-h-11">
            Kelola sumber
          </Link>
        }
      />
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Gagal memuat", level: 2 })
    ).toBeTruthy();
    expect(screen.getByText("Coba lagi beberapa saat lagi.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("link", { name: "Kelola sumber" }).getAttribute("href")
    ).toBe("/sources");
  });
});
