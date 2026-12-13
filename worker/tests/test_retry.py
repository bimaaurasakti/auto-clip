import pytest

from worker.utils.retry import (
    RateLimitExhaustedError,
    call_with_retry,
    is_rate_limit_error,
)


class FakeAPIError(Exception):
    def __init__(self, code: int, message: str = "") -> None:
        super().__init__(message)
        self.code = code


def test_is_rate_limit_error_detects_429_and_resource_exhausted() -> None:
    assert is_rate_limit_error(FakeAPIError(429, "Too Many Requests")) is True
    assert is_rate_limit_error(RuntimeError("429 RESOURCE_EXHAUSTED")) is True
    assert is_rate_limit_error(FakeAPIError(400, "Bad Request")) is False
    assert is_rate_limit_error(RuntimeError("request_id=14290 failed")) is False


def test_call_with_retry_succeeds_after_429_with_min_65s_wait() -> None:
    sleep_calls: list[float] = []
    attempts = {"count": 0}

    def flaky() -> str:
        attempts["count"] += 1
        if attempts["count"] < 3:
            raise FakeAPIError(429, "Quota exceeded")
        return "ok"

    result = call_with_retry(
        flaky,
        max_retries=3,
        base_wait_sec=65,
        sleep_fn=sleep_calls.append,
    )

    assert result == "ok"
    assert attempts["count"] == 3
    assert len(sleep_calls) == 2
    assert all(wait >= 65.0 for wait in sleep_calls)


def test_call_with_retry_does_not_retry_non_429() -> None:
    sleep_calls: list[float] = []

    def bad_request() -> str:
        raise FakeAPIError(400, "Invalid argument")

    with pytest.raises(FakeAPIError):
        call_with_retry(bad_request, max_retries=3, base_wait_sec=65, sleep_fn=sleep_calls.append)

    assert sleep_calls == []


def test_call_with_retry_raises_rate_limit_exhausted() -> None:
    sleep_calls: list[float] = []

    def always_limited() -> str:
        raise FakeAPIError(429, "Quota exceeded")

    with pytest.raises(RateLimitExhaustedError):
        call_with_retry(always_limited, max_retries=2, base_wait_sec=65, sleep_fn=sleep_calls.append)

    assert len(sleep_calls) == 2


def test_call_with_retry_retries_503_unavailable_and_succeeds() -> None:
    attempts = {"count": 0}
    sleep_calls: list[float] = []

    def flaky_503() -> str:
        attempts["count"] += 1
        if attempts["count"] < 2:
            raise FakeAPIError(503, "503 UNAVAILABLE. high demand")
        return "recovered"

    result = call_with_retry(
        flaky_503,
        max_retries=3,
        base_wait_sec=65,
        sleep_fn=sleep_calls.append,
    )

    assert result == "recovered"
    assert attempts["count"] == 2
    assert len(sleep_calls) == 1
    assert sleep_calls[0] >= 65.0


def test_call_with_retry_raises_rate_limit_exhausted_on_persistent_503() -> None:
    sleep_calls: list[float] = []

    def always_unavailable() -> str:
        raise RuntimeError("503 UNAVAILABLE: This model is currently experiencing high demand.")

    with pytest.raises(RateLimitExhaustedError):
        call_with_retry(always_unavailable, max_retries=2, base_wait_sec=65, sleep_fn=sleep_calls.append)

    assert len(sleep_calls) == 2
