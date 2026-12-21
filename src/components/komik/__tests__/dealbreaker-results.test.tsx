import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useDealbreakers } from "../dealbreaker-results";
import { useSettingsStore } from "@/shared/store/settings-store";
import { normalizeBlacklist } from "@/shared/lib/dealbreakers";

function BlurFixture() {
  const filter = useDealbreakers();
  const rows = [
    { id: "a", title: "Action Story", genres: ["Action"] },
    { id: "b", title: "Calm Story", genres: ["Slice of Life"] },
  ];
  const result = filter(rows, (row) => ({ genres: row.genres }));
  return (
    <div>
      {result.items.map((row) =>
        result.protect(row, <a key={row.id} href={`/manga/${row.id}`}>{row.title}</a>),
      )}
    </div>
  );
}

describe("useDealbreakers blur enforcement", () => {
  afterEach(() => {
    useSettingsStore.getState().setDealbreakerBlacklist(normalizeBlacklist());
  });

  it("marks blurred cards inert and aria-hidden until revealed, then re-blurs", () => {
    useSettingsStore.getState().setDealbreakerBlacklist({ tags: ["action"], mode: "blur" });
    const { container } = render(<BlurFixture />);

    expect(screen.getByRole("link", { name: "Calm Story" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Action Story" })).toBeNull();
    const inertWrapper = container.querySelector("[inert]");
    expect(inertWrapper).not.toBeNull();
    expect(inertWrapper?.getAttribute("aria-hidden")).toBe("true");
    expect(inertWrapper?.className).toContain("blur-lg");

    fireEvent.click(screen.getByRole("button", { name: "Tampilkan" }));
    expect(screen.getByRole("link", { name: "Action Story" })).toBeTruthy();
    expect(container.querySelector("[inert]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Buramkan lagi" }));
    expect(screen.queryByRole("link", { name: "Action Story" })).toBeNull();
    expect(container.querySelector("[inert]")).not.toBeNull();
  });
});
