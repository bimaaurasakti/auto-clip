from __future__ import annotations

import random
import re
import time
from collections.abc import Callable
from typing import TypeVar

T = TypeVar("T")


class RateLimitExhaustedError(RuntimeError):
    """Raised when Gemini API 429 retries are exhausted."""


_TRANSIENT_STATUS_CODES = frozenset({429, 500, 502, 503, 504})


def is_rate_limit_error(exc: BaseException) -> bool:
    """Return True if an exception represents an HTTP 429 or transient 5xx error."""
    code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    if code in _TRANSIENT_STATUS_CODES:
        return True
    msg = str(exc).upper()
    return (
        re.search(r"\b(429|500|502|503|504)\b", msg) is not None
        or "RESOURCE_EXHAUSTED" in msg
        or "RATE_LIMIT" in msg
        or "UNAVAILABLE" in msg
    )


def call_with_retry(
    fn: Callable[[], T],
    *,
    max_retries: int = 3,
    base_wait_sec: int = 65,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> T:
    """Execute fn() with >=65s exponential backoff on HTTP 429 errors."""
    effective_base = max(65, base_wait_sec)
    last_exc: BaseException | None = None

    for attempt in range(max_retries + 1):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001
            if not is_rate_limit_error(exc):
                raise
            last_exc = exc
            if attempt >= max_retries:
                break
            backoff = effective_base * (2**attempt) + random.uniform(0.0, 5.0)
            sleep_fn(backoff)

    raise RateLimitExhaustedError(
        f"Rate limit persisted after {max_retries} retries: {last_exc}"
    ) from last_exc
