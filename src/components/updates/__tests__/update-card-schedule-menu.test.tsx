import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UpdateCard, type WeeklyMangaItem } from "../updates-list";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    <a href={href} {...props}>{children}</a>,
}));

vi.mock("@/components/ui/dropdown-menu", async () => {
  const React = await import("react");
  const Select = React.createContext<{ value?: string; onChange: (value: string) => void }>({ onChange: () => undefined });
  type Children = { children?: React.ReactNode };
  return {
    DropdownMenu: ({ children }: Children) => <div>{children}</div>,
    DropdownMenuTrigger: ({ children }: Children) => <>{children}</>,
    DropdownMenuContent: ({ children }: Children) => <div role="menu">{children}</div>,
    DropdownMenuLabel: ({ children }: Children) => <div>{children}</div>,
    DropdownMenuRadioGroup: ({ children, value, onValueChange }: Children & { value?: string; onValueChange: (value: string) => void }) =>
      <Select.Provider value={{ value, onChange: onValueChange }}>{children}</Select.Provider>,
    DropdownMenuRadioItem: ({ children, value }: Children & { value: string }) => {
      const ctx = React.useContext(Select);
      return <button role="menuitemradio" aria-checked={ctx.value === value} onClick={() => ctx.onChange(value)}>{children}</button>;
    },
  };
});

const baseItem: WeeklyMangaItem = {
  key: "src::one",
  sourceId: "src",
  mangaId: "one",
  mangaTitle: "Judul Satu",
  sourceName: "Sumber",
  inferredDay: 2,
  effectiveDay: 2,
};

describe("UpdateCard schedule menu", () => {
  it("keeps the release-day picker inside a compact menu instead of a full-width select", () => {
    render(<UpdateCard item={baseItem} onScheduleChange={vi.fn()} />);

    const trigger = screen.getByRole("button", { name: "Jadwal rilis untuk Judul Satu" });
    expect(trigger.className).toContain("min-h-11");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("link", { name: /Mulai baca Judul Satu/ })).toBeTruthy();
  });

  it("shows the estimate as metadata only when asked (the Semua tab)", () => {
    const { rerender } = render(<UpdateCard item={baseItem} onScheduleChange={vi.fn()} showScheduleDay />);
    expect(screen.getByText("Estimasi · Selasa")).toBeTruthy();

    rerender(<UpdateCard item={{ ...baseItem, releaseDay: 3, effectiveDay: 3 }} onScheduleChange={vi.fn()} showScheduleDay />);
    expect(screen.getByText("Jadwal · Rabu")).toBeTruthy();

    rerender(<UpdateCard item={baseItem} onScheduleChange={vi.fn()} />);
    expect(screen.queryByText(/Estimasi ·/)).toBeNull();
  });

  it("reports the chosen day, and an empty value for automatic", () => {
    const onScheduleChange = vi.fn();
    render(<UpdateCard item={{ ...baseItem, releaseDay: 3, effectiveDay: 3 }} onScheduleChange={onScheduleChange} />);

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Jumat" }));
    expect(onScheduleChange).toHaveBeenLastCalledWith("5");

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Otomatis · Selasa" }));
    expect(onScheduleChange).toHaveBeenLastCalledWith("");
  });
});
