import { describe, expect, it } from "vitest";
import { extractDiscoverySearchIntent } from "../discovery-intent";

const heldOut = [
  ["stories that make me laugh", "Comedy"], ["a silly story with jokes", "Comedy"],
  ["ingin bacaan yang bikin ngakak", "Comedy"], ["cerita lucu buat hiburan", "Comedy"],
  ["a scary tale about ghosts", "Horror"], ["a haunted place with a ghost", "Horror"],
  ["baca yang bikin merinding", "Horror"], ["cerita seram di rumah angker", "Horror"],
  ["stories about falling in love", "Romance"], ["a heartfelt first love", "Romance"],
  ["bacaan tentang jatuh cinta", "Romance"], ["cerita cinta antara teman", "Romance"],
  ["a magical story with dragons", "Fantasy"], ["spells and wizards in a kingdom", "Fantasy"],
  ["cerita tentang kerajaan ajaib", "Fantasy"], ["petualangan naga dan penyihir", "Fantasy"],
] as const;

describe("learned bilingual discovery recommendation", () => {
  it("adds genre recognition on held-out paraphrases with conservative abstention", () => {
    let correct = 0;
    let baseline = 0;
    for (const [prompt, expected] of heldOut) {
      const query = `recommend: ${prompt}`;
      const current = extractDiscoverySearchIntent(query, { allowLearnedRecommendation: true });
      const deterministic = extractDiscoverySearchIntent(query);
      if (current.learnedRecommendation) {
        expect(current.extractedGenres).toEqual([expected]);
        expect(current.intent.catalogRequest).toEqual({ genres: [expected], hideNsfw: true });
        expect(current.textQuery).toBe("");
        correct++;
      } else {
        expect(current.textQuery).toBe(query);
      }
      if (deterministic.extractedGenres.includes(expected)) baseline++;
    }
    expect(correct).toBeGreaterThanOrEqual(12);
    expect(correct - baseline).toBeGreaterThanOrEqual(8);
  });

  it.each([
    "an investigative story", "komik bertema olahraga", "tell me a story", "summer falling leaves",
    "the dragon academy", "malam di sekolah lama", "a funny horror story", "a story about a wizard but no dragons",
    "scary stories #horror", "bikin merinding tanpa hantu", "x".repeat(130),
  ])("preserves the literal query on abstention (%s)", (prompt) => {
    const query = `rekomendasi: ${prompt}`;
    expect(extractDiscoverySearchIntent(query, { allowLearnedRecommendation: true })).toMatchObject({
      applied: false,
      textQuery: query,
    });
  });

  it("keeps ordinary title parsing unchanged with or without the model", () => {
    for (const query of ["Solo Leveling", "Action Mask", "School Rumble", "stories that make me laugh"]) {
      expect(extractDiscoverySearchIntent(query, { allowLearnedRecommendation: true }))
        .toEqual(extractDiscoverySearchIntent(query));
    }
  });
});
