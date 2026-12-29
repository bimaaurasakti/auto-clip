import { describe, expect, it } from "vitest";
import { computeSubtitleEditDiff } from "@/lib/subtitle-learning";
import type { SubtitleSegment } from "@/lib/types";

function makeSeg(words: string[]): SubtitleSegment {
  return {
    start: 0,
    end: words.length * 0.5,
    words: words.map((word, idx) => ({
      word,
      start: idx * 0.5,
      end: (idx + 1) * 0.5,
    })),
  };
}

describe("computeSubtitleEditDiff", () => {
  it("extracts single-word typo replacement", () => {
    const before = [makeSeg(["pakai", "otoklip", "sekarang"])];
    const after = [makeSeg(["pakai", "AutoClip", "sekarang"])];
    const diff = computeSubtitleEditDiff(before, after);

    expect(diff.beforeText).toBe("pakai otoklip sekarang");
    expect(diff.afterText).toBe("pakai AutoClip sekarang");
    expect(diff.replacements).toEqual([{ wrong: "otoklip", right: "AutoClip" }]);
  });

  it("extracts multi-word phrase correction", () => {
    const before = [makeSeg(["belajar", "oto", "klip", "harian"])];
    const after = [makeSeg(["belajar", "AutoClip", "harian"])];
    const diff = computeSubtitleEditDiff(before, after);

    expect(diff.replacements).toEqual([{ wrong: "oto klip", right: "AutoClip" }]);
  });

  it("returns empty replacements on no-op save", () => {
    const before = [makeSeg(["halo", "dunia"])];
    const after = [makeSeg(["halo", "dunia"])];
    const diff = computeSubtitleEditDiff(before, after);

    expect(diff.replacements).toEqual([]);
  });

  it("captures capitalization fix", () => {
    const before = [makeSeg(["pakai", "supabase"])];
    const after = [makeSeg(["pakai", "Supabase"])];
    const diff = computeSubtitleEditDiff(before, after);

    expect(diff.replacements).toEqual([{ wrong: "supabase", right: "Supabase" }]);
  });
});
