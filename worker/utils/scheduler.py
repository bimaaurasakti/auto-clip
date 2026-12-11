from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta, timezone, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

_FALLBACK_OFFSETS: dict[str, int] = {
    "UTC": 0,
    "ASIA/JAKARTA": 7,
    "WIB": 7,
    "ASIA/MAKASSAR": 8,
    "WITA": 8,
    "ASIA/JAYAPURA": 9,
    "WIT": 9,
}


def _resolve_timezone(tz_name: str) -> tzinfo:
    cleaned = tz_name.strip() or "UTC"
    try:
        return ZoneInfo(cleaned)
    except ZoneInfoNotFoundError:
        offset_hours = _FALLBACK_OFFSETS.get(cleaned.upper(), 0)
        return timezone(timedelta(hours=offset_hours))


def parse_iso_datetime(value: str | datetime | None) -> datetime | None:
    """Parse an ISO-8601 string or datetime into a UTC-aware datetime."""
    if value is None:
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        if raw.endswith("Z") or raw.endswith("z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
    else:
        return None

    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def format_rfc3339_utc(value: str | datetime) -> str:
    """Format a datetime or ISO string as strict UTC RFC 3339 (YYYY-MM-DDTHH:MM:SSZ)."""
    dt = parse_iso_datetime(value)
    if dt is None:
        raise ValueError(f"Invalid datetime value: {value!r}")
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def is_schedule_due(
    scheduled_at: str | datetime | None,
    *,
    now: datetime | None = None,
) -> bool:
    """Return True when scheduled_at is unset or has reached/passed current UTC time."""
    if scheduled_at is None:
        return True
    target = parse_iso_datetime(scheduled_at)
    if target is None:
        return True
    current = parse_iso_datetime(now) or datetime.now(timezone.utc)
    return target <= current


def compute_next_prime_time(
    *,
    now: datetime | None = None,
    timezone_name: str = "Asia/Jakarta",
    prime_hours: Sequence[int] = (12, 18, 20),
    occupied_slots: Sequence[str | datetime] = (),
    min_lead_minutes: int = 15,
    min_gap_minutes: int = 90,
) -> datetime:
    """Select the next non-conflicting prime-time slot in the target timezone, returned in UTC."""
    current_utc = parse_iso_datetime(now) or datetime.now(timezone.utc)
    tz = _resolve_timezone(timezone_name)
    local_now = current_utc.astimezone(tz)
    min_allowed_utc = current_utc + timedelta(minutes=max(0, min_lead_minutes))

    valid_hours = sorted({h for h in prime_hours if 0 <= int(h) <= 23}) or [12, 18, 20]
    occupied_dts = [
        dt
        for slot in occupied_slots
        if (dt := parse_iso_datetime(slot)) is not None
    ]
    gap_delta = timedelta(minutes=max(0, min_gap_minutes))

    for day_offset in range(0, 15):
        candidate_date = (local_now + timedelta(days=day_offset)).date()
        for hour in valid_hours:
            candidate_local = datetime(
                candidate_date.year,
                candidate_date.month,
                candidate_date.day,
                int(hour),
                0,
                0,
                tzinfo=tz,
            )
            candidate_utc = candidate_local.astimezone(timezone.utc)
            if candidate_utc < min_allowed_utc:
                continue
            if any(abs(candidate_utc - occ) < gap_delta for occ in occupied_dts):
                continue
            return candidate_utc

    fallback = (local_now + timedelta(days=1)).replace(
        hour=valid_hours[0], minute=0, second=0, microsecond=0
    )
    return fallback.astimezone(timezone.utc)
