import { describe, expect, it } from "vitest";
import { findActiveSubtitleText, updateSegmentText } from "@/lib/subtitle";
import type { SubtitleSegment } from "@/lib/types";

describe("subtitle helpers", () => {
  it("updateSegmentText preserves per-word timings when word count matches", () => {
    const segment: SubtitleSegment = {
      start: 1.0,
      end: 2.2,
      words: [
        { word: "Halo", start: 1.0, end: 1.5 },
        { word: "dunia", start: 1.6, end: 2.2 },
      ],
    };

    const updated = updateSegmentText(segment, "Hai semua");
    expect(updated.words).toEqual([
      { word: "Hai", start: 1.0, end: 1.5 },
      { word: "semua", start: 1.6, end: 2.2 },
    ]);
  });

  it("updateSegmentText distributes timing proportionally when word count changes", () => {
    const segment: SubtitleSegment = {
      start: 1.0,
      end: 3.0,
      words: [{ word: "gatau", start: 1.0, end: 3.0 }],
    };

    const updated = updateSegmentText(segment, "nggak tahu");
    expect(updated.words).toHaveLength(2);
    expect(updated.words[0].word).toBe("nggak");
    expect(updated.words[0].start).toBe(1.0);
    expect(updated.words[1].word).toBe("tahu");
    expect(updated.words[1].end).toBe(3.0);
    expect(updated.words[0].end).toBeLessThanOrEqual(updated.words[1].start);
  });

  it("findActiveSubtitleText returns active segment words and highlighted word index", () => {
    const segments: SubtitleSegment[] = [
      {
        start: 1.0,
        end: 2.5,
        words: [
          { word: "Ini", start: 1.0, end: 1.4 },
          { word: "tes", start: 1.5, end: 2.5 },
        ],
      },
    ];

    expect(findActiveSubtitleText(segments, 0.5)).toBeNull();
    expect(findActiveSubtitleText(segments, 1.2)).toEqual({
      words: ["Ini", "tes"],
      activeWordIndex: 0,
    });
    expect(findActiveSubtitleText(segments, 1.8)).toEqual({
      words: ["Ini", "tes"],
      activeWordIndex: 1,
    });
  });
});
