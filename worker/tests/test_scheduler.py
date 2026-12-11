from __future__ import annotations

from datetime import datetime, timezone

from worker.utils.scheduler import (
    compute_next_prime_time,
    format_rfc3339_utc,
    is_schedule_due,
    parse_iso_datetime,
)


def test_parse_iso_datetime_and_format_rfc3339_utc() -> None:
    dt_z = parse_iso_datetime("2026-12-15T11:00:00Z")
    assert dt_z == datetime(2026, 12, 15, 11, 0, 0, tzinfo=timezone.utc)
    assert format_rfc3339_utc("2026-12-15T18:00:00+07:00") == "2026-12-15T11:00:00Z"
    assert parse_iso_datetime(None) is None
    assert parse_iso_datetime("   ") is None


def test_is_schedule_due_checks_utc_timestamps() -> None:
    now = datetime(2026, 12, 11, 10, 0, tzinfo=timezone.utc)
    assert is_schedule_due(None, now=now) is True
    assert is_schedule_due("2026-12-11T09:59:00Z", now=now) is True
    assert is_schedule_due("2026-12-11T10:00:00Z", now=now) is True
    assert is_schedule_due("2026-12-11T11:00:00Z", now=now) is False


def test_compute_next_prime_time_picks_wib_prime_hour_and_skips_occupied() -> None:
    # 2026-12-11 06:00 UTC == 13:00 WIB -> next prime slot >= 15 min lead is 18:00 WIB (11:00 UTC)
    now = datetime(2026, 12, 11, 6, 0, tzinfo=timezone.utc)
    slot1 = compute_next_prime_time(now=now, timezone_name="Asia/Jakarta", prime_hours=(12, 18, 20))
    assert slot1 == datetime(2026, 12, 11, 11, 0, tzinfo=timezone.utc)

    # Occupy 18:00 WIB (11:00 UTC) -> should pick 20:00 WIB (13:00 UTC)
    slot2 = compute_next_prime_time(
        now=now,
        timezone_name="Asia/Jakarta",
        prime_hours=(12, 18, 20),
        occupied_slots=["2026-12-11T11:10:00Z"],
    )
    assert slot2 == datetime(2026, 12, 11, 13, 0, tzinfo=timezone.utc)

    # Occupy both 18:00 WIB and 20:00 WIB -> rolls over to tomorrow 12:00 WIB (05:00 UTC)
    slot3 = compute_next_prime_time(
        now=now,
        timezone_name="Asia/Jakarta",
        prime_hours=(12, 18, 20),
        occupied_slots=["2026-12-11T11:00:00Z", "2026-12-11T13:00:00Z"],
    )
    assert slot3 == datetime(2026, 12, 12, 5, 0, tzinfo=timezone.utc)
