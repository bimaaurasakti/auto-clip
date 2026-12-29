from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import Any

from google.genai import types

from worker.media.subtitle import SubtitleSegment, WordTiming
from worker.utils.retry import call_with_retry


@dataclass(frozen=True)
class CorrectionRule:
    """A single learned or manual subtitle replacement entry."""

    wrong_text: str
    correct_text: str
    scope: str = "GLOBAL"
    channel_id: str | None = None
    occurrence_count: int = 1
    is_active: bool = True
    auto_apply_rule: bool = False


@dataclass(frozen=True)
class SubtitleMemory:
    """Aggregated Global + Per-Channel learning memory loaded before transcription."""

    rules: list[CorrectionRule] = field(default_factory=list)
    few_shot_examples: list[dict[str, str]] = field(default_factory=list)

    @property
    def deterministic_rules(self) -> list[CorrectionRule]:
        return [r for r in self.rules if r.is_active and r.auto_apply_rule and r.wrong_text.strip() and r.correct_text.strip()]

    @property
    def hotword_terms(self) -> list[str]:
        """Deduplicated target terms prioritizing CHANNEL scope over GLOBAL scope."""
        ordered = sorted(
            (r for r in self.rules if r.is_active and r.correct_text.strip()),
            key=lambda r: (0 if r.scope == "CHANNEL" else 1, -r.occurrence_count),
        )
        seen: set[str] = set()
        terms: list[str] = []
        for rule in ordered:
            term = rule.correct_text.strip()
            key = term.lower()
            if not term or key in seen:
                continue
            seen.add(key)
            terms.append(term)
        return terms


def _normalize_token(token: str) -> str:
    return re.sub(r"^[^\w']+|[^\w']+$", "", token.strip(), flags=re.UNICODE).lower()


def _extract_affixes(token: str) -> tuple[str, str, str]:
    """Split a token into (leading_punct, core, trailing_punct)."""
    match = re.match(r"^([^\w']*)(.*?)([^\w']*)$", token, flags=re.UNICODE)
    if not match:
        return "", token, ""
    return match.group(1), match.group(2), match.group(3)


def build_whisper_conditioning(
    memory: SubtitleMemory | None,
    *,
    max_hotwords: int = 40,
    max_prompt_chars: int = 400,
) -> tuple[str | None, str | None]:
    """Build bounded (hotwords, initial_prompt) strings for faster-whisper."""
    if memory is None:
        return None, None
    terms = memory.hotword_terms[: max(0, max_hotwords)]
    if not terms:
        return None, None

    hotwords = ", ".join(terms)
    prompt_terms: list[str] = []
    prefix = "Kosakata dan nama penting: "
    total_len = len(prefix)
    for term in terms:
        addition = len(term) + (2 if prompt_terms else 0)
        if total_len + addition > max_prompt_chars:
            break
        prompt_terms.append(term)
        total_len += addition
    initial_prompt = f"{prefix}{', '.join(prompt_terms)}." if prompt_terms else None
    return hotwords or None, initial_prompt


def memory_from_dicts(raw: Mapping[str, Any] | None) -> SubtitleMemory:
    """Convert raw Supabase payload dict into a typed SubtitleMemory instance."""
    if not raw:
        return SubtitleMemory()
    raw_rules = raw.get("rules") or []
    rules: list[CorrectionRule] = []
    for item in raw_rules:
        if not isinstance(item, Mapping):
            continue
        wrong = str(item.get("wrong_text") or "").strip()
        correct = str(item.get("correct_text") or "").strip()
        if not wrong or not correct:
            continue
        rules.append(
            CorrectionRule(
                wrong_text=wrong,
                correct_text=correct,
                scope=str(item.get("scope") or "GLOBAL").upper(),
                channel_id=str(item["channel_id"]) if item.get("channel_id") else None,
                occurrence_count=max(1, int(item.get("occurrence_count") or 1)),
                is_active=bool(item.get("is_active", True)),
                auto_apply_rule=bool(item.get("auto_apply_rule", False)),
            )
        )

    raw_examples = raw.get("few_shot_examples") or []
    examples: list[dict[str, str]] = []
    for ex in raw_examples:
        if not isinstance(ex, Mapping):
            continue
        before = str(ex.get("before_text") or ex.get("wrong") or "").strip()
        after = str(ex.get("after_text") or ex.get("right") or "").strip()
        if before and after and before != after:
            examples.append({"wrong": before, "right": after})

    return SubtitleMemory(rules=rules, few_shot_examples=examples)


def apply_deterministic_rules(
    segments: Sequence[SubtitleSegment],
    rules: Sequence[CorrectionRule],
) -> list[SubtitleSegment]:
    """Apply auto-promoted deterministic word/phrase replacements while preserving timestamps.

    Precedence:
    1. Multi-word rules longest-first
    2. CHANNEL scope overrides GLOBAL scope for identical wrong_text
    """
    active_rules = [
        r for r in rules if r.is_active and r.auto_apply_rule and r.wrong_text.strip() and r.correct_text.strip()
    ]
    if not segments or not active_rules:
        return list(segments)

    # Deduplicate by normalized wrong_text, preferring CHANNEL scope
    deduped: dict[tuple[str, ...], CorrectionRule] = {}
    for rule in sorted(active_rules, key=lambda r: (0 if r.scope == "CHANNEL" else 1, -r.occurrence_count)):
        key = tuple(_normalize_token(t) for t in rule.wrong_text.split() if _normalize_token(t))
        if not key or key in deduped:
            continue
        deduped[key] = rule

    sorted_patterns = sorted(deduped.items(), key=lambda kv: len(kv[0]), reverse=True)
    if not sorted_patterns:
        return list(segments)

    new_segments: list[SubtitleSegment] = []
    for seg in segments:
        words = list(seg.words)
        norm_words = [_normalize_token(w.word) for w in words]
        out_words: list[WordTiming] = []
        idx = 0
        n = len(words)
        while idx < n:
            matched_len = 0
            matched_rule: CorrectionRule | None = None
            for pattern, rule in sorted_patterns:
                plen = len(pattern)
                if idx + plen <= n and tuple(norm_words[idx : idx + plen]) == pattern:
                    matched_len = plen
                    matched_rule = rule
                    break
            if matched_rule is None:
                out_words.append(words[idx])
                idx += 1
                continue

            span = words[idx : idx + matched_len]
            lead, _, _ = _extract_affixes(span[0].word)
            _, _, trail = _extract_affixes(span[-1].word)
            repl_tokens = [t for t in matched_rule.correct_text.strip().split() if t]
            if not repl_tokens:
                idx += matched_len
                continue

            span_start = span[0].start
            span_end = max(span_start + 0.02, span[-1].end)
            if len(repl_tokens) == 1:
                out_words.append(
                    WordTiming(
                        word=f"{lead}{repl_tokens[0]}{trail}",
                        start=span_start,
                        end=span_end,
                    )
                )
            else:
                step = (span_end - span_start) / len(repl_tokens)
                for r_idx, r_tok in enumerate(repl_tokens):
                    tok_text = r_tok
                    if r_idx == 0:
                        tok_text = f"{lead}{tok_text}"
                    if r_idx == len(repl_tokens) - 1:
                        tok_text = f"{tok_text}{trail}"
                    w_start = round(span_start + r_idx * step, 3)
                    w_end = round(span_end if r_idx == len(repl_tokens) - 1 else span_start + (r_idx + 1) * step, 3)
                    out_words.append(WordTiming(word=tok_text, start=w_start, end=max(w_start + 0.02, w_end)))
            idx += matched_len

        if out_words:
            new_segments.append(SubtitleSegment(start=seg.start, end=seg.end, words=out_words))
    return new_segments


def compute_segment_replacements(
    before_segments: Sequence[SubtitleSegment],
    after_segments: Sequence[SubtitleSegment],
    *,
    max_phrase_words: int = 4,
) -> list[dict[str, str]]:
    """Extract compact word/phrase replacements between before and after subtitle segments."""
    before_tokens = [w.word.strip() for seg in before_segments for w in seg.words if w.word.strip()]
    after_tokens = [w.word.strip() for seg in after_segments for w in seg.words if w.word.strip()]
    if not before_tokens or not after_tokens:
        return []

    matcher = SequenceMatcher(
        a=[_normalize_token(t) for t in before_tokens],
        b=[_normalize_token(t) for t in after_tokens],
        autojunk=False,
    )
    replacements: list[dict[str, str]] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag != "replace":
            continue
        if (i2 - i1) > max_phrase_words or (j2 - j1) > max_phrase_words:
            continue
        wrong = " ".join(before_tokens[i1:i2]).strip()
        right = " ".join(after_tokens[j1:j2]).strip()
        if wrong and right and wrong != right:
            replacements.append({"wrong": wrong, "right": right})
    return replacements


def _build_post_correct_prompt(
    flat_words: Sequence[WordTiming],
    *,
    memory: SubtitleMemory,
    language: str | None = None,
) -> str:
    indexed_line = " ".join(f"{idx}:{w.word}" for idx, w in enumerate(flat_words))
    parts = [
        "Perbaiki HANYA typo, salah dengar Whisper, ejaan slang/campur bahasa Indonesia-Inggris, "
        "dan nama orang/brand/istilah khusus pada transkrip berindeks di bawah.",
        "ATURAN KETAT:",
        "- JANGAN ubah makna, jangan hapus kata, jangan parafrase kalimat.",
        "- Kembalikan HANYA array JSON berisi kata yang perlu diperbaiki: "
        '[{"i": <index>, "w": "<kata_baru>"}].',
        "- Jika tidak ada yang perlu diperbaiki, kembalikan [].",
    ]
    if language:
        parts.append(f"Bahasa utama klip: {language}.")
    terms = memory.hotword_terms[:30]
    if terms:
        parts.append(f"Kosakata/nama benar yang sering dipakai: {', '.join(terms)}.")
    if memory.few_shot_examples:
        ex_lines = [
            f'- "{ex["wrong"]}" -> "{ex["right"]}"'
            for ex in memory.few_shot_examples[:10]
        ]
        parts.append("Contoh koreksi asli pengguna sebelumnya:\n" + "\n".join(ex_lines))
    parts.append(f"\nTranskrip berindeks:\n{indexed_line}")
    return "\n".join(parts)


def _extract_json_array(raw_text: str) -> list[dict[str, Any]]:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    parsed = json.loads(text)
    if not isinstance(parsed, list):
        raise ValueError("Gemini post-correction output must be a JSON array.")
    return [item for item in parsed if isinstance(item, dict)]


def post_correct_with_gemini(
    genai_client: Any,
    segments: Sequence[SubtitleSegment],
    *,
    memory: SubtitleMemory | None,
    language: str | None = None,
    model_name: str = "gemini-3.5-flash-lite",
    max_retries: int = 2,
    base_wait_sec: int = 10,
) -> list[SubtitleSegment]:
    """Run a lightweight diff-only Gemini post-correction pass preserving ALL word timestamps.

    Fails safely: returns input `segments` unchanged if client/memory is empty or any error occurs.
    """
    if not segments or genai_client is None or memory is None:
        return list(segments)
    if not memory.hotword_terms and not memory.few_shot_examples:
        return list(segments)

    flat_refs: list[tuple[int, int, WordTiming]] = []
    flat_words: list[WordTiming] = []
    for seg_idx, seg in enumerate(segments):
        for w_idx, word in enumerate(seg.words):
            flat_refs.append((seg_idx, w_idx, word))
            flat_words.append(word)

    if not flat_words:
        return list(segments)

    prompt = _build_post_correct_prompt(flat_words, memory=memory, language=language)

    def _call() -> Any:
        return genai_client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                temperature=0.0,
                response_mime_type="application/json",
            ),
        )

    try:
        response = call_with_retry(_call, max_retries=max_retries, base_wait_sec=base_wait_sec)
        raw_text = getattr(response, "text", "") or ""
        patches = _extract_json_array(raw_text)
    except Exception:  # noqa: BLE001
        return list(segments)

    replacements_by_index: dict[int, str] = {}
    max_idx = len(flat_words) - 1
    for patch in patches:
        raw_i = patch.get("i")
        raw_w = patch.get("w")
        if not isinstance(raw_i, int) or isinstance(raw_i, bool):
            continue
        if not (0 <= raw_i <= max_idx):
            continue
        if not isinstance(raw_w, str):
            continue
        cleaned = raw_w.strip()
        if not cleaned or len(cleaned) > 60:
            continue
        replacements_by_index[raw_i] = cleaned

    if not replacements_by_index:
        return list(segments)

    updated_words_per_seg: list[list[WordTiming]] = [list(seg.words) for seg in segments]
    for flat_idx, new_word_text in replacements_by_index.items():
        seg_idx, w_idx, orig = flat_refs[flat_idx]
        updated_words_per_seg[seg_idx][w_idx] = WordTiming(
            word=new_word_text,
            start=orig.start,
            end=orig.end,
        )

    return [
        SubtitleSegment(start=seg.start, end=seg.end, words=updated_words_per_seg[s_idx])
        for s_idx, seg in enumerate(segments)
    ]


def preserve_edited_words_on_retrim(
    old_segments: Sequence[SubtitleSegment],
    new_segments: Sequence[SubtitleSegment],
    *,
    start_delta_sec: float = 0.0,
    max_time_diff_sec: float = 0.45,
) -> list[SubtitleSegment]:
    """Preserve user-edited word text from old_segments onto new_segments after re-trim.

    start_delta_sec = prev_start_time - new_start_time (positive shifts old words later,
    negative shifts old words earlier when the clip start boundary moves).
    Newly extended head/tail words from new_segments are always kept untouched.
    """
    if not old_segments or not new_segments:
        return list(new_segments)

    shifted_old_words: list[tuple[float, float, str]] = []
    for seg in old_segments:
        for w in seg.words:
            text = w.word.strip()
            if not text:
                continue
            s = float(w.start) + start_delta_sec
            e = float(w.end) + start_delta_sec
            if e <= 0.0:
                continue
            shifted_old_words.append((max(0.0, s), e, text))

    if not shifted_old_words:
        return list(new_segments)

    used_indices: set[int] = set()
    merged: list[SubtitleSegment] = []
    for seg in new_segments:
        new_words: list[WordTiming] = []
        for nw in seg.words:
            best_idx: int | None = None
            best_diff = max_time_diff_sec + 1e-9
            for idx, (os_t, _oe_t, _ot) in enumerate(shifted_old_words):
                if idx in used_indices:
                    continue
                diff = abs(os_t - float(nw.start))
                if diff <= max_time_diff_sec and diff < best_diff:
                    best_diff = diff
                    best_idx = idx
            if best_idx is not None:
                used_indices.add(best_idx)
                preserved_text = shifted_old_words[best_idx][2]
                new_words.append(WordTiming(word=preserved_text, start=nw.start, end=nw.end))
            else:
                new_words.append(nw)
        merged.append(SubtitleSegment(start=seg.start, end=seg.end, words=new_words))
    return merged
