import type { SubtitleSegment, SubtitleWord } from "@/lib/types";

/**
 * Update a segment's text while keeping word timings accurate.
 * Preserves original per-word timestamps if word count matches; otherwise
 * distributes [segment.start, segment.end] proportionally by character length.
 */
export function updateSegmentText(
  segment: SubtitleSegment,
  newText: string,
): SubtitleSegment {
  const tokens = newText
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  if (tokens.length === 0) {
    return segment;
  }

  if (tokens.length === segment.words.length) {
    return {
      ...segment,
      words: segment.words.map((w, idx) => ({
        ...w,
        word: tokens[idx],
      })),
    };
  }

  const start = segment.start;
  const end = Math.max(start + 0.05 * tokens.length, segment.end);
  const totalDuration = end - start;
  const totalChars = tokens.reduce((sum, token) => sum + token.length, 0);

  let cursor = start;
  const words: SubtitleWord[] = tokens.map((token, idx) => {
    const share = totalChars > 0 ? token.length / totalChars : 1 / tokens.length;
    const wordStart = Number(cursor.toFixed(3));
    const wordEnd =
      idx === tokens.length - 1
        ? Number(end.toFixed(3))
        : Number(Math.max(wordStart + 0.02, cursor + totalDuration * share).toFixed(3));
    cursor = wordEnd;
    return {
      word: token,
      start: wordStart,
      end: wordEnd,
    };
  });

  return {
    start,
    end,
    words,
  };
}

export interface ActiveSubtitleOverlay {
  words: string[];
  activeWordIndex: number;
}

/**
 * Find the active subtitle segment and highlighted word index for a video timestamp.
 */
export function findActiveSubtitleText(
  segments: SubtitleSegment[],
  currentTimeSec: number,
): ActiveSubtitleOverlay | null {
  for (const seg of segments) {
    if (currentTimeSec >= seg.start && currentTimeSec <= seg.end && seg.words.length > 0) {
      let activeWordIndex = 0;
      for (let i = 0; i < seg.words.length; i += 1) {
        const w = seg.words[i];
        if (currentTimeSec >= w.start && currentTimeSec <= w.end) {
          activeWordIndex = i;
          break;
        }
        if (currentTimeSec > w.end) {
          activeWordIndex = i;
        }
      }
      return {
        words: seg.words.map((w) => w.word),
        activeWordIndex,
      };
    }
  }
  return null;
}
