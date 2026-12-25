import { describe, expect, it } from "vitest";
import { ratingBatchSchema } from "./rating-batch.schema";

describe("rating batch request schema", () => {
  it("preserves valid input, repeated and blank titles, and ignored extra keys", () => {
    expect(ratingBatchSchema.parse({ titles: ["", "Title", "Title"], unused: true })).toEqual({ titles: ["", "Title", "Title"] });
    expect(ratingBatchSchema.safeParse({ titles: Array(20).fill("x".repeat(120)) }).success).toBe(true);
  });

  it.each([null, {}, { titles: [] }, { titles: [null] }, { titles: [42] },
    { titles: Array(21).fill("Title") }, { titles: ["x".repeat(121)] }])("rejects invalid input %j", (raw) => {
    expect(ratingBatchSchema.safeParse(raw).success).toBe(false);
  });
});
