from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal

import httpx

PublishStatus = Literal["PUBLISHED", "FAILED", "SKIPPED"]


def utc_now_iso() -> str:
    """Return the current UTC timestamp formatted as ISO-8601."""
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class PublishPlatformResult:
    """Normalized per-platform publish outcome stored inside clips.publish_results."""

    platform: str
    status: PublishStatus
    external_id: str | None = None
    url: str | None = None
    error: str | None = None
    updated_at: str = field(default_factory=utc_now_iso)

    @classmethod
    def success(
        cls,
        platform: str,
        *,
        external_id: str | None = None,
        url: str | None = None,
    ) -> PublishPlatformResult:
        return cls(platform=platform, status="PUBLISHED", external_id=external_id, url=url, error=None)

    @classmethod
    def failed(cls, platform: str, error: str) -> PublishPlatformResult:
        return cls(platform=platform, status="FAILED", external_id=None, url=None, error=error)

    @classmethod
    def skipped(cls, platform: str, reason: str | None = None) -> PublishPlatformResult:
        return cls(platform=platform, status="SKIPPED", external_id=None, url=None, error=reason)

    def to_json_dict(self) -> dict[str, Any]:
        """Serialize to the JSONB object shape expected by Supabase clips.publish_results."""
        return {
            "status": self.status,
            "external_id": self.external_id,
            "url": self.url,
            "error": self.error,
            "updated_at": self.updated_at,
        }


@contextmanager
def http_client_scope(
    http_client: httpx.Client | None,
    *,
    timeout: float = 60.0,
) -> Iterator[httpx.Client]:
    """Yield an injected httpx.Client or manage a temporary client's lifecycle."""
    if http_client is not None:
        yield http_client
        return
    with httpx.Client(timeout=timeout) as client:
        yield client


def extract_http_error(resp: httpx.Response) -> str:
    """Extract a concise human-readable error message from an HTTP error response."""
    try:
        payload = resp.json()
    except ValueError:
        text = resp.text.strip()
        return f"HTTP {resp.status_code}: {text[:300]}" if text else f"HTTP {resp.status_code}"

    if isinstance(payload, dict):
        err = payload.get("error")
        if isinstance(err, dict):
            msg = err.get("message") or err.get("code") or str(err)
            return f"HTTP {resp.status_code}: {msg}"
        desc = payload.get("error_description") or payload.get("message") or err
        if desc:
            return f"HTTP {resp.status_code}: {desc}"
    return f"HTTP {resp.status_code}: {payload}"
