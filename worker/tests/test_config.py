from pathlib import Path
import pytest

from worker.config import Settings, load_settings


@pytest.fixture(autouse=True)
def _isolate_dotenv(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("worker.config.load_dotenv", lambda *args, **kwargs: False)


def test_load_settings_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123")
    monkeypatch.delenv("GEMINI_MODEL_STAGE1", raising=False)
    monkeypatch.delenv("GEMINI_MODEL_STAGE2", raising=False)
    monkeypatch.delenv("GEMINI_MODEL_STAGE3", raising=False)
    monkeypatch.delenv("GEMINI_RETRY_WAIT_SEC", raising=False)
    monkeypatch.delenv("GEMINI_MAX_RETRIES", raising=False)

    settings = load_settings()

    assert isinstance(settings, Settings)
    assert settings.gemini_api_key == "test-key-123"
    assert settings.model_stage1 == "gemini-3.5-flash-lite"
    assert settings.model_stage2 == "gemini-3.8-flash"
    assert settings.model_stage3 == "gemini-4-hydrogen"
    assert settings.retry_wait_sec == 65
    assert settings.max_retries == 3
    assert isinstance(settings.work_dir, Path)
    assert isinstance(settings.output_dir, Path)


def test_load_settings_requires_gemini_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    with pytest.raises(ValueError, match="GEMINI_API_KEY"):
        load_settings(require_gemini_key=True)


def test_load_settings_allows_optional_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    settings = load_settings(require_gemini_key=False)
    assert settings.gemini_api_key is None


def test_load_settings_treats_blank_env_strings_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "   ")
    monkeypatch.setenv("GEMINI_MODEL_STAGE1", "")
    monkeypatch.setenv("GEMINI_MODEL_STAGE2", "   ")
    monkeypatch.setenv("GEMINI_MODEL_STAGE3", "")
    monkeypatch.setenv("GEMINI_RETRY_WAIT_SEC", "")
    monkeypatch.setenv("GEMINI_MAX_RETRIES", "  ")
    monkeypatch.setenv("YOUTUBE_COOKIES_PATH", "   ")
    monkeypatch.setenv("WORK_DIR", "")
    monkeypatch.setenv("OUTPUT_DIR", "  ")

    settings = load_settings(require_gemini_key=False)

    assert settings.gemini_api_key is None
    assert settings.model_stage1 == "gemini-3.5-flash-lite"
    assert settings.model_stage2 == "gemini-3.8-flash"
    assert settings.model_stage3 == "gemini-4-hydrogen"
    assert settings.retry_wait_sec == 65
    assert settings.max_retries == 3
    assert settings.cookies_path is None
    assert settings.yt_dlp_proxy is None
    assert settings.work_dir == Path("./tmp_media")
    assert settings.output_dir == Path("./output_clips")


def test_load_settings_reads_yt_dlp_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("YT_DLP_PROXY", "http://user:pass@proxy.example.com:8080")

    settings = load_settings(require_gemini_key=False)

    assert settings.yt_dlp_proxy == "http://user:pass@proxy.example.com:8080"


def test_load_settings_clamps_retry_wait_and_max_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123")
    monkeypatch.setenv("GEMINI_RETRY_WAIT_SEC", "10")
    monkeypatch.setenv("GEMINI_MAX_RETRIES", "0")

    settings = load_settings()

    assert settings.retry_wait_sec == 65
    assert settings.max_retries == 1


def test_load_settings_loads_cloud_config_and_normalizes_urls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("SUPABASE_URL", "https://demo.supabase.co/")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "srv-secret")
    monkeypatch.setenv("R2_ACCOUNT_ID", "acc-123")
    monkeypatch.setenv("R2_ACCESS_KEY_ID", "r2-ak")
    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "r2-sk")
    monkeypatch.setenv("R2_BUCKET_NAME", "autoclip-clips")
    monkeypatch.setenv("R2_PUBLIC_URL", "https://media.example.com/")

    settings = load_settings(require_gemini_key=False, require_cloud=True)

    assert settings.supabase_url == "https://demo.supabase.co"
    assert settings.supabase_service_role_key == "srv-secret"
    assert settings.r2_account_id == "acc-123"
    assert settings.r2_access_key_id == "r2-ak"
    assert settings.r2_secret_access_key == "r2-sk"
    assert settings.r2_bucket_name == "autoclip-clips"
    assert settings.r2_public_url == "https://media.example.com"
    assert settings.r2_endpoint_url == "https://acc-123.r2.cloudflarestorage.com"
    assert settings.has_supabase_config is True
    assert settings.has_r2_config is True


def test_load_settings_require_cloud_raises_on_missing_vars(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in (
        "SUPABASE_URL",
        "SUPABASE_SERVICE_ROLE_KEY",
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_BUCKET_NAME",
        "R2_PUBLIC_URL",
    ):
        monkeypatch.delenv(key, raising=False)

    with pytest.raises(ValueError, match="SUPABASE_URL"):
        load_settings(require_gemini_key=False, require_cloud=True)


def test_load_settings_treats_blank_cloud_strings_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", "   ")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "")
    monkeypatch.setenv("R2_ACCOUNT_ID", "  ")
    monkeypatch.setenv("R2_ACCESS_KEY_ID", "")
    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "  ")
    monkeypatch.setenv("R2_BUCKET_NAME", "")
    monkeypatch.setenv("R2_PUBLIC_URL", "  ")

    settings = load_settings(require_gemini_key=False, require_cloud=False)

    assert settings.supabase_url is None
    assert settings.r2_endpoint_url is None
    assert settings.has_supabase_config is False
    assert settings.has_r2_config is False


def test_load_settings_publisher_defaults_and_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in (
        "YT_CLIENT_ID",
        "YT_CLIENT_SECRET",
        "YT_REFRESH_TOKEN",
        "YT_PRIVACY_STATUS",
        "IG_USER_ID",
        "IG_ACCESS_TOKEN",
        "IG_GRAPH_BASE_URL",
        "IG_POLL_INTERVAL_SEC",
        "IG_POLL_TIMEOUT_SEC",
        "TIKTOK_ACCESS_TOKEN",
        "TIKTOK_POST_MODE",
        "TIKTOK_PRIVACY_LEVEL",
        "TIKTOK_UPLOAD_SOURCE",
        "TIKTOK_POLL_INTERVAL_SEC",
        "TIKTOK_POLL_TIMEOUT_SEC",
    ):
        monkeypatch.delenv(key, raising=False)

    defaults = load_settings(require_gemini_key=False)
    assert defaults.yt_client_id is None
    assert defaults.yt_privacy_status == "private"
    assert defaults.ig_graph_base_url == "https://graph.facebook.com/v21.0"
    assert defaults.ig_poll_interval_sec == 5
    assert defaults.ig_poll_timeout_sec == 180
    assert defaults.tiktok_post_mode == "direct"
    assert defaults.tiktok_privacy_level == "SELF_ONLY"
    assert defaults.tiktok_upload_source == "FILE_UPLOAD"
    assert defaults.tiktok_poll_interval_sec == 5
    assert defaults.tiktok_poll_timeout_sec == 180

    monkeypatch.setenv("YT_CLIENT_ID", "yt-cid")
    monkeypatch.setenv("YT_CLIENT_SECRET", "yt-csec")
    monkeypatch.setenv("YT_REFRESH_TOKEN", "yt-rtok")
    monkeypatch.setenv("YT_PRIVACY_STATUS", "UNLISTED")
    monkeypatch.setenv("IG_USER_ID", "ig-uid")
    monkeypatch.setenv("IG_ACCESS_TOKEN", "ig-tok")
    monkeypatch.setenv("IG_GRAPH_BASE_URL", "https://graph.instagram.com/v21.0/")
    monkeypatch.setenv("TIKTOK_ACCESS_TOKEN", "tt-tok")
    monkeypatch.setenv("TIKTOK_POST_MODE", "DIRECT")
    monkeypatch.setenv("TIKTOK_PRIVACY_LEVEL", "PUBLIC_TO_EVERYONE")
    monkeypatch.setenv("TIKTOK_UPLOAD_SOURCE", "pull_from_url")

    custom = load_settings(require_gemini_key=False)
    assert custom.yt_client_id == "yt-cid"
    assert custom.yt_client_secret == "yt-csec"
    assert custom.yt_refresh_token == "yt-rtok"
    assert custom.yt_privacy_status == "unlisted"
    assert custom.ig_user_id == "ig-uid"
    assert custom.ig_access_token == "ig-tok"
    assert custom.ig_graph_base_url == "https://graph.instagram.com/v21.0"
    assert custom.tiktok_access_token == "tt-tok"
    assert custom.tiktok_post_mode == "direct"
    assert custom.tiktok_privacy_level == "PUBLIC_TO_EVERYONE"
    assert custom.tiktok_upload_source == "PULL_FROM_URL"


def test_load_settings_subfase4b_defaults_overrides_and_clamping(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in (
        "ENABLE_FACE_TRACKING",
        "FACE_TRACKING_SAMPLE_FPS",
        "FACE_TRACKING_ANALYSIS_WIDTH",
        "SMART_SCHEDULER_TIMEZONE",
        "SMART_SCHEDULER_PRIME_HOURS",
        "FEW_SHOT_TOP_CLIPS_LIMIT",
    ):
        monkeypatch.delenv(key, raising=False)

    defaults = load_settings(require_gemini_key=False)
    assert defaults.enable_face_tracking is True
    assert defaults.face_tracking_sample_fps == 2.0
    assert defaults.face_tracking_analysis_width == 480
    assert defaults.scheduler_timezone == "Asia/Jakarta"
    assert defaults.scheduler_prime_hours == (12, 18, 20)
    assert defaults.few_shot_top_clips_limit == 5

    monkeypatch.setenv("ENABLE_FACE_TRACKING", "false")
    monkeypatch.setenv("FACE_TRACKING_SAMPLE_FPS", "10.0")
    monkeypatch.setenv("FACE_TRACKING_ANALYSIS_WIDTH", "100")
    monkeypatch.setenv("SMART_SCHEDULER_TIMEZONE", "UTC")
    monkeypatch.setenv("SMART_SCHEDULER_PRIME_HOURS", "20, 9, invalid, 25, 12, 9")
    monkeypatch.setenv("FEW_SHOT_TOP_CLIPS_LIMIT", "99")

    clamped = load_settings(require_gemini_key=False)
    assert clamped.enable_face_tracking is False
    assert clamped.face_tracking_sample_fps == 5.0
    assert clamped.face_tracking_analysis_width == 160
    assert clamped.scheduler_timezone == "UTC"
    assert clamped.scheduler_prime_hours == (9, 12, 20)
    assert clamped.few_shot_top_clips_limit == 5

    monkeypatch.setenv("SMART_SCHEDULER_PRIME_HOURS", "invalid,-1")
    monkeypatch.setenv("FEW_SHOT_TOP_CLIPS_LIMIT", "-3")
    fallback = load_settings(require_gemini_key=False)
    assert fallback.scheduler_prime_hours == (12, 18, 20)
    assert fallback.few_shot_top_clips_limit == 0


def test_load_settings_viral_playbook_defaults_and_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ("SUBTITLE_STYLE", "ENABLE_HOOK_BANNER", "ENABLE_CAMERA_ZOOM"):
        monkeypatch.delenv(key, raising=False)

    defaults = load_settings(require_gemini_key=False)
    assert defaults.subtitle_style == "viral"
    assert defaults.enable_hook_banner is False
    assert defaults.enable_camera_zoom is True

    monkeypatch.setenv("SUBTITLE_STYLE", "karaoke")
    monkeypatch.setenv("ENABLE_HOOK_BANNER", "true")
    monkeypatch.setenv("ENABLE_CAMERA_ZOOM", "false")
    custom = load_settings(require_gemini_key=False)
    assert custom.subtitle_style == "karaoke"
    assert custom.enable_hook_banner is True
    assert custom.enable_camera_zoom is False


def test_load_settings_min_virality_score_default_override_and_clamping(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MIN_VIRALITY_SCORE", raising=False)
    defaults = load_settings(require_gemini_key=False)
    assert defaults.min_virality_score == 70

    monkeypatch.setenv("MIN_VIRALITY_SCORE", "82")
    custom = load_settings(require_gemini_key=False)
    assert custom.min_virality_score == 82

    monkeypatch.setenv("MIN_VIRALITY_SCORE", "150")
    assert load_settings(require_gemini_key=False).min_virality_score == 100

    monkeypatch.setenv("MIN_VIRALITY_SCORE", "-10")
    assert load_settings(require_gemini_key=False).min_virality_score == 0


def test_load_settings_watermark_defaults_to_none_and_allows_override(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("WATERMARK_TEXT", raising=False)
    assert load_settings(require_gemini_key=False).watermark_text is None

    monkeypatch.setenv("WATERMARK_TEXT", "   ")
    assert load_settings(require_gemini_key=False).watermark_text is None

    monkeypatch.setenv("WATERMARK_TEXT", "@Custom")
    assert load_settings(require_gemini_key=False).watermark_text == "@Custom"
