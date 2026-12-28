import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReadingCleanup } from "../reading-cleanup";
import { useCollectionStore } from "@/shared/store/collection-store";

describe("reading cleanup disclosure", () => {
  it("only offers a management disclosure when cleanup controls exist", () => {
    useCollectionStore.setState({readingStatusByManga:{}});
    render(<ReadingCleanup groups={[]} history={[]} />);
    expect(screen.queryByText("Kelola riwayat")).toBeNull();
    act(() => useCollectionStore.setState({readingStatusByManga:{"shinigami::one":"reading"}}));
    expect(screen.getByText("Kelola riwayat").closest("summary")).not.toBeNull();
    act(() => useCollectionStore.setState({readingStatusByManga:{}}));
    expect(screen.queryByText("Kelola riwayat")).toBeNull();
  });
});
