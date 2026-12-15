export interface Match {
  score: number;
  indices: number[];
}

export function fuzzy(text: string, query: string): Match | undefined {
  const needle = Array.from(query.toLowerCase());
  if (!needle.length) return;
  const letters = Array.from(text);
  const lower = letters.map(letter => letter.toLowerCase());
  const startsWord = (index: number) => index === 0 || /[^\p{L}\p{N}]/u.test(letters[index - 1])
    || (/[a-z]/.test(letters[index - 1]) && /[A-Z]/.test(letters[index]));
  const exact = lower.findIndex((_, index) => needle.every((letter, offset) => lower[index + offset] === letter));
  if (exact >= 0) {
    return { score: 300 + (startsWord(exact) ? 20 : 0) - Math.min(exact, 50), indices: needle.map((_, index) => exact + index) };
  }

  for (const wordStartsOnly of [true, false]) {
    const indices: number[] = [];
    for (let index = 0; index < letters.length && indices.length < needle.length; index++) {
      if (lower[index] === needle[indices.length] && (!wordStartsOnly || startsWord(index))) indices.push(index);
    }
    if (indices.length === needle.length) {
      const span = indices[indices.length - 1] - indices[0];
      return { score: (wordStartsOnly ? 200 : 100) - Math.min(span, 60), indices };
    }
  }
}
