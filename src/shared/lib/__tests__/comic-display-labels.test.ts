import { describe, expect, it } from "vitest";
import { formatDisplayFormat, formatDisplayStatus } from "../comic-display-labels";

describe("comic-display-labels", () => {
  it("formats known comic formats into Title Case and omits unknown sentinels", () => {
    expect(formatDisplayFormat("manhwa")).toBe("Manhwa");
    expect(formatDisplayFormat("MANGA")).toBe("Manga");
    expect(formatDisplayFormat("one-shot")).toBe("One-Shot");
    expect(formatDisplayFormat("UNKNOWN")).toBeNull();
    expect(formatDisplayFormat("unknown")).toBeNull();
    expect(formatDisplayFormat("N/A")).toBeNull();
    expect(formatDisplayFormat("-")).toBeNull();
    expect(formatDisplayFormat("")).toBeNull();
    expect(formatDisplayFormat(undefined)).toBeNull();
  });

  it("localizes publication statuses and hides unknown enums", () => {
    expect(formatDisplayStatus("ONGOING")).toBe("Berlanjut");
    expect(formatDisplayStatus("publishing")).toBe("Berlanjut");
    expect(formatDisplayStatus("COMPLETED")).toBe("Tamat");
    expect(formatDisplayStatus("finished")).toBe("Tamat");
    expect(formatDisplayStatus("ON_HIATUS")).toBe("Hiatus");
    expect(formatDisplayStatus("CANCELLED")).toBe("Dihentikan");
    expect(formatDisplayStatus("UNKNOWN")).toBeNull();
    expect(formatDisplayStatus("unknown")).toBeNull();
    expect(formatDisplayStatus("")).toBeNull();
    expect(formatDisplayStatus(null)).toBeNull();
  });
});
