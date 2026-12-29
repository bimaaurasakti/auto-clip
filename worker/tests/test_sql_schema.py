from pathlib import Path
import re


MIGRATION_PATH = Path("supabase/migrations/0001_initial_schema.sql")


def test_migration_file_exists_and_defines_all_tables() -> None:
    assert MIGRATION_PATH.exists()
    sql = MIGRATION_PATH.read_text(encoding="utf-8")

    for table in ("video_queue", "clips", "monitored_channels", "ai_logs"):
        assert re.search(rf"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?{table}\b", sql, re.IGNORECASE), (
            f"Missing CREATE TABLE for {table}"
        )


def test_migration_includes_spec_columns_and_statuses() -> None:
    sql = MIGRATION_PATH.read_text(encoding="utf-8")

    # Spec Section 3.3: retry_count & video_queue statuses
    assert "retry_count" in sql
    for status in ("QUEUED", "PROCESSING", "COMPLETED", "FAILED", "RETRY_TOMORROW"):
        assert f"'{status}'" in sql

    # Spec Section 3.5: clips validation_status including PARTIAL_FAILED
    for status in ("PENDING_REVIEW", "PUBLISHING", "PARTIAL_FAILED", "PUBLISHED", "REJECTED"):
        assert f"'{status}'" in sql

    # Required columns across tables
    for col in (
        "youtube_video_id",
        "queue_order",
        "r2_object_key",
        "video_url",
        "target_platforms",
        "publish_results",
        "views_count",
        "channel_id",
        "model_name",
        "stage",
        "prompt_tokens",
        "output_tokens",
    ):
        assert col in sql


def test_migration_enables_strict_rls_without_anon_policies() -> None:
    sql = MIGRATION_PATH.read_text(encoding="utf-8")

    for table in ("video_queue", "clips", "monitored_channels", "ai_logs"):
        assert re.search(
            rf"ALTER\s+TABLE\s+(?:public\.)?{table}\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY\s*;",
            sql,
            re.IGNORECASE,
        ), f"RLS must be enabled on {table}"

    # Spec Section 3.2: no policies allowing anon/authenticated browser access
    assert re.search(r"CREATE\s+POLICY\b.*\bTO\s+anon\b", sql, re.IGNORECASE | re.DOTALL) is None
    assert re.search(r"CREATE\s+POLICY\b.*\bTO\s+authenticated\b", sql, re.IGNORECASE | re.DOTALL) is None


def test_subtitle_editor_migration_adds_columns() -> None:
    migration_path = Path("supabase/migrations/0002_subtitle_editor.sql")
    assert migration_path.exists(), "0002_subtitle_editor.sql must exist"
    sql = migration_path.read_text(encoding="utf-8")
    assert "clean_r2_object_key" in sql
    assert "subtitle_segments" in sql
    assert "JSONB" in sql.upper()


def test_video_queue_skipped_migration_allows_skipped_status() -> None:
    migration_path = Path("supabase/migrations/0005_video_queue_skipped.sql")
    assert migration_path.exists(), "0005_video_queue_skipped.sql must exist"
    sql = migration_path.read_text(encoding="utf-8")
    assert "video_queue" in sql
    for status in ("QUEUED", "PROCESSING", "COMPLETED", "FAILED", "RETRY_TOMORROW", "SKIPPED"):
        assert f"'{status}'" in sql


def test_subtitle_learning_migration_defines_tables_and_rls() -> None:
    migration_path = Path("supabase/migrations/0007_subtitle_learning.sql")
    assert migration_path.exists(), "0007_subtitle_learning.sql must exist"
    sql = migration_path.read_text(encoding="utf-8")

    for snippet in (
        "channel_id",
        "channel_name",
        "raw_subtitle_segments",
        "subtitle_edit_count",
        "subtitle_corrections",
        "subtitle_edit_logs",
        "auto_apply_rule",
        "occurrence_count",
    ):
        assert snippet in sql, f"Missing {snippet} in 0007_subtitle_learning.sql"

    for table in ("subtitle_corrections", "subtitle_edit_logs"):
        assert re.search(
            rf"ALTER\s+TABLE\s+(?:public\.)?{table}\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY\s*;",
            sql,
            re.IGNORECASE,
        ), f"RLS must be enabled on {table}"
