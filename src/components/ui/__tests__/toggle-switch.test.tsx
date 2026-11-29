import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ToggleSwitch } from "../toggle-switch";

describe("ToggleSwitch", () => {
  it("exposes its checkbox name and forwards a toggle change", () => {
    const onCheckedChange = vi.fn();
    render(
      <ToggleSwitch
        checked={false}
        label="Tampilkan Komiku di Jelajah"
        onCheckedChange={onCheckedChange}
      />,
    );

    const checkbox = screen.getByRole("checkbox", {
      name: "Tampilkan Komiku di Jelajah",
    });
    expect(checkbox).toBeTruthy();
    fireEvent.click(checkbox);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});
