const training = {
  Comedy: [
    "something funny and silly", "make me laugh", "lighthearted jokes and absurd situations",
    "yang lucu dan konyol", "bikin ngakak", "bacaan jenaka untuk hiburan",
  ],
  Horror: [
    "a creepy ghost story", "give me a good scare", "something scary with haunted houses",
    "kisah hantu yang menyeramkan", "bikin merinding ketakutan", "rumah angker penuh arwah",
  ],
  Romance: [
    "a sweet love story", "two people falling in love", "a heartfelt relationship and first crush",
    "kisah cinta yang manis", "dua orang jatuh cinta", "tentang hubungan dan cinta pertama",
  ],
  Fantasy: [
    "dragons in a magical kingdom", "adventures with wizards and magic", "a world of spells and mythical creatures",
    "naga di kerajaan ajaib", "dunia penyihir dan mantra", "petualangan dengan ilmu sihir",
  ],
  other: [
    "action mask", "school rumble", "solo leveling", "what can i read", "bacaan apa saja",
    "look up a particular title", "cari judul tertentu", "a true story about a family", "cerita keluarga",
  ],
} as const;

function features(text: string): Map<string, number> {
  const vector = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    vector.set(word, 2);
    const padded = ` ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) {
      const trigram = padded.slice(i, i + 3);
      vector.set(`:${trigram}`, 1);
    }
  }
  const norm = Math.hypot(...vector.values());
  for (const [key, value] of vector) vector.set(key, value / norm);
  return vector;
}

// A nearest-neighbor text classifier trained on repository-authored examples.
const references = Object.entries(training).map(([label, examples]) => ({
  label,
  vectors: examples.map(features),
}));

export function predictRecommendationGenre(query: string): string | undefined {
  if (query.length > 120 || !/^[a-z ]+$/i.test(query) ||
      /\b(?:no|not|never|without|except|avoid|exclude|but|or|nor|tanpa|jangan|bukan|kecuali|tidak|nggak|enggak|gak|atau|tapi|hindari)\b/i.test(query)) {
    return;
  }
  if (query.trim().split(/\s+/).length < 3) return;
  const vector = features(query);
  const ranked = references.map(({ label, vectors }) => ({
    label,
    score: Math.max(...vectors.map((example) => {
      let similarity = 0;
      for (const [key, value] of vector) similarity += value * (example.get(key) ?? 0);
      return similarity;
    })),
  })).sort((a, b) => b.score - a.score);
  const [best, second] = ranked;
  if (best.label !== "other" && best.score >= 0.35 && best.score - second.score >= 0.12) {
    return best.label;
  }
}
