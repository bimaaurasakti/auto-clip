import type { SubtitleSegment } from "@/lib/types";

export interface SubtitleReplacement {
  wrong: string;
  right: string;
}

export interface SubtitleEditDiff {
  beforeText: string;
  afterText: string;
  replacements: SubtitleReplacement[];
}

function normalizeToken(token: string): string {
  return token
    .trim()
    .replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "")
    .toLowerCase();
}

function flattenWords(segments: readonly SubtitleSegment[] | null | undefined): string[] {
  if (!Array.isArray(segments)) return [];
  const words: string[] = [];
  for (const seg of segments) {
    if (!seg || !Array.isArray(seg.words)) continue;
    for (const w of seg.words) {
      const text = typeof w?.word === "string" ? w.word.trim() : "";
      if (text) words.push(text);
    }
  }
  return words;
}

/**
 * Compute minimal word/phrase replacements between two subtitle segment arrays
 * using Longest Common Subsequence alignment on normalized tokens.
 */
export function computeSubtitleEditDiff(
  beforeSegments: readonly SubtitleSegment[] | null | undefined,
  afterSegments: readonly SubtitleSegment[] | null | undefined,
  maxPhraseWords = 4,
): SubtitleEditDiff {
  const beforeWords = flattenWords(beforeSegments);
  const afterWords = flattenWords(afterSegments);
  const beforeText = beforeWords.join(" ");
  const afterText = afterWords.join(" ");

  if (beforeWords.length === 0 || afterWords.length === 0 || beforeText === afterText) {
    return { beforeText, afterText, replacements: [] };
  }

  const a = beforeWords.map(normalizeToken);
  const b = afterWords.map(normalizeToken);
  const m = a.length;
  const n = b.length;

  // Guardrail against oversized O(m*n) DP tables on huge clips
  if (m * n > 250_000) {
    return { beforeText, afterText, replacements: [] };
  }

  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j] && beforeWords[i] === afterWords[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  // Collect matched anchor indices
  const anchors: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j] && beforeWords[i] === afterWords[j]) {
      anchors.push([i, j]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  anchors.push([m, n]);

  const replacements: SubtitleReplacement[] = [];
  let prevA = 0;
  let prevB = 0;
  for (const [endA, endB] of anchors) {
    const lenA = endA - prevA;
    const lenB = endB - prevB;
    if (lenA > 0 && lenB > 0 && lenA <= maxPhraseWords && lenB <= maxPhraseWords) {
      const wrong = beforeWords.slice(prevA, endA).join(" ").trim();
      const right = afterWords.slice(prevB, endB).join(" ").trim();
      if (wrong && right && wrong !== right) {
        replacements.push({ wrong, right });
      }
    }
    prevA = endA + 1;
    prevB = endB + 1;
  }

  return { beforeText, afterText, replacements };
}
