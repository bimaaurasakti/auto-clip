from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv


@dataclass(frozen=True)
class Settings:
    """Runtime configuration for the AutoClip Python worker."""

    gemini_api_key: str | None
    model_stage1: str
    model_stage2: str
    model_stage3: str
    retry_wait_sec: int
    max_retries: int
    cookies_path: Path | None
    work_dir: Path
    output_dir: Path
    yt_dlp_proxy: str | None = None
    supabase_url: str | None = None
    supabase_service_role_key: str | None = None
    r2_account_id: str | None = None
    r2_access_key_id: str | None = None
    r2_secret_access_key: str | None = None
    r2_bucket_name: str | None = None
    r2_public_url: str | None = None
    yt_client_id: str | None = None
    yt_client_secret: str | None = None
    yt_refresh_token: str | None = None
    yt_privacy_status: str = "private"
    ig_user_id: str | None = None
    ig_access_token: str | None = None
    ig_graph_base_url: str = "https://graph.facebook.com/v21.0"
    ig_poll_interval_sec: int = 5
    ig_poll_timeout_sec: int = 180
    tiktok_client_key: str | None = None
    tiktok_client_secret: str | None = None
    tiktok_refresh_token: str | None = None
    tiktok_access_token: str | None = None
    tiktok_post_mode: str = "inbox"
    tiktok_privacy_level: str = "SELF_ONLY"
    tiktok_upload_source: str = "FILE_UPLOAD"
    tiktok_poll_interval_sec: int = 5
    tiktok_poll_timeout_sec: int = 180
    enable_subtitles: bool = True
    subtitle_style: str = "viral"
    whisper_model_size: str = "small"
    whisper_device: str = "cpu"
    whisper_compute_type: str = "int8"
    enable_hook_banner: bool = False
    enable_camera_zoom: bool = True
    watermark_text: str | None = "@AutoClip"
    telegram_bot_token: str | None = None
    telegram_chat_id: str | None = None
    enable_face_tracking: bool = True
    face_tracking_sample_fps: float = 2.0
    face_tracking_analysis_width: int = 480
    scheduler_timezone: str = "Asia/Jakarta"
    scheduler_prime_hours: tuple[int, ...] = (12, 18, 20)
    few_shot_top_clips_limit: int = 5
    min_virality_score: int = 70
    enable_subtitle_learning: bool = True
    enable_subtitle_llm_postcorrect: bool = True
    subtitle_auto_apply_threshold: int = 2
    subtitle_few_shot_limit: int = 10

    @property
    def has_supabase_config(self) -> bool:
        return bool(self.supabase_url and self.supabase_service_role_key)

    @property
    def has_r2_config(self) -> bool:
        return bool(
            self.r2_account_id
            and self.r2_access_key_id
            and self.r2_secret_access_key
            and self.r2_bucket_name
            and self.r2_public_url
        )

    @property
    def r2_endpoint_url(self) -> str | None:
        if not self.r2_account_id:
            return None
        return f"https://{self.r2_account_id}.r2.cloudflarestorage.com"

    @property
    def has_youtube_publish_config(self) -> bool:
        return bool(self.yt_client_id and self.yt_client_secret and self.yt_refresh_token)

    @property
    def has_instagram_publish_config(self) -> bool:
        return bool(self.ig_user_id and self.ig_access_token)

    @property
    def has_tiktok_oauth_config(self) -> bool:
        return bool(
            self.tiktok_client_key
            and self.tiktok_client_secret
            and self.tiktok_refresh_token
        )

    @property
    def has_tiktok_publish_config(self) -> bool:
        return bool(self.tiktok_access_token or self.has_tiktok_oauth_config)

    @property
    def has_telegram_config(self) -> bool:
        return bool(self.telegram_bot_token and self.telegram_chat_id)


def _env_or_default(name: str, default: str) -> str:
    value = os.getenv(name)
    if value is None or not value.strip():
        return default
    return value.strip()


def _optional_env(name: str, *, strip_trailing_slash: bool = False) -> str | None:
    value = _env_or_default(name, "")
    if not value:
        return None
    return value.rstrip("/") if strip_trailing_slash else value


def _parse_prime_hours(raw: str, default: tuple[int, ...] = (12, 18, 20)) -> tuple[int, ...]:
    hours: set[int] = set()
    for token in raw.split(","):
        cleaned = token.strip()
        if not cleaned:
            continue
        try:
            hour = int(cleaned)
        except ValueError:
            continue
        if 0 <= hour <= 23:
            hours.add(hour)
    return tuple(sorted(hours)) if hours else default


def load_settings(require_gemini_key: bool = True, require_cloud: bool = False) -> Settings:
    """Load worker settings from environment variables and optional .env file."""
    load_dotenv(override=False)

    api_key = _optional_env("GEMINI_API_KEY")
    if require_gemini_key and not api_key:
        raise ValueError("GEMINI_API_KEY environment variable is required.")

    cookies_raw = _env_or_default("YOUTUBE_COOKIES_PATH", "")
    cookies_path = Path(cookies_raw) if cookies_raw else None

    settings = Settings(
        gemini_api_key=api_key,
        model_stage1=_env_or_default("GEMINI_MODEL_STAGE1", "gemini-3.5-flash-lite"),
        model_stage2=_env_or_default("GEMINI_MODEL_STAGE2", "gemini-3.8-flash"),
        model_stage3=_env_or_default("GEMINI_MODEL_STAGE3", "gemini-4-hydrogen"),
        retry_wait_sec=max(65, int(_env_or_default("GEMINI_RETRY_WAIT_SEC", "65"))),
        max_retries=max(1, int(_env_or_default("GEMINI_MAX_RETRIES", "3"))),
        cookies_path=cookies_path,
        yt_dlp_proxy=_optional_env("YT_DLP_PROXY"),
        work_dir=Path(_env_or_default("WORK_DIR", "./tmp_media")),
        output_dir=Path(_env_or_default("OUTPUT_DIR", "./output_clips")),
        supabase_url=_optional_env("SUPABASE_URL", strip_trailing_slash=True),
        supabase_service_role_key=_optional_env("SUPABASE_SERVICE_ROLE_KEY"),
        r2_account_id=_optional_env("R2_ACCOUNT_ID"),
        r2_access_key_id=_optional_env("R2_ACCESS_KEY_ID"),
        r2_secret_access_key=_optional_env("R2_SECRET_ACCESS_KEY"),
        r2_bucket_name=_optional_env("R2_BUCKET_NAME"),
        r2_public_url=_optional_env("R2_PUBLIC_URL", strip_trailing_slash=True),
        yt_client_id=_optional_env("YT_CLIENT_ID"),
        yt_client_secret=_optional_env("YT_CLIENT_SECRET"),
        yt_refresh_token=_optional_env("YT_REFRESH_TOKEN"),
        yt_privacy_status=_env_or_default("YT_PRIVACY_STATUS", "private").lower(),
        ig_user_id=_optional_env("IG_USER_ID"),
        ig_access_token=_optional_env("IG_ACCESS_TOKEN"),
        ig_graph_base_url=_env_or_default("IG_GRAPH_BASE_URL", "https://graph.facebook.com/v21.0").rstrip("/"),
        ig_poll_interval_sec=max(1, int(_env_or_default("IG_POLL_INTERVAL_SEC", "5"))),
        ig_poll_timeout_sec=max(5, int(_env_or_default("IG_POLL_TIMEOUT_SEC", "180"))),
        tiktok_client_key=_optional_env("TIKTOK_CLIENT_KEY"),
        tiktok_client_secret=_optional_env("TIKTOK_CLIENT_SECRET"),
        tiktok_refresh_token=_optional_env("TIKTOK_REFRESH_TOKEN"),
        tiktok_access_token=_optional_env("TIKTOK_ACCESS_TOKEN"),
        tiktok_post_mode=_env_or_default("TIKTOK_POST_MODE", "inbox").lower(),
        tiktok_privacy_level=_env_or_default("TIKTOK_PRIVACY_LEVEL", "SELF_ONLY").upper(),
        tiktok_upload_source=_env_or_default("TIKTOK_UPLOAD_SOURCE", "FILE_UPLOAD").upper(),
        tiktok_poll_interval_sec=max(1, int(_env_or_default("TIKTOK_POLL_INTERVAL_SEC", "5"))),
        tiktok_poll_timeout_sec=max(5, int(_env_or_default("TIKTOK_POLL_TIMEOUT_SEC", "180"))),
        enable_subtitles=_env_or_default("ENABLE_SUBTITLES", "true").lower() in {"1", "true", "yes", "on"},
        subtitle_style=_env_or_default("SUBTITLE_STYLE", "viral").lower(),
        whisper_model_size=_env_or_default("WHISPER_MODEL_SIZE", "small"),
        whisper_device=_env_or_default("WHISPER_DEVICE", "cpu"),
        whisper_compute_type=_env_or_default("WHISPER_COMPUTE_TYPE", "int8"),
        enable_hook_banner=_env_or_default("ENABLE_HOOK_BANNER", "false").lower() in {"1", "true", "yes", "on"},
        enable_camera_zoom=_env_or_default("ENABLE_CAMERA_ZOOM", "true").lower() in {"1", "true", "yes", "on"},
        watermark_text=_optional_env("WATERMARK_TEXT") if os.getenv("WATERMARK_TEXT") is not None else "@AutoClip",
        telegram_bot_token=_optional_env("TELEGRAM_BOT_TOKEN"),
        telegram_chat_id=_optional_env("TELEGRAM_CHAT_ID"),
        enable_face_tracking=_env_or_default("ENABLE_FACE_TRACKING", "true").lower() in {"1", "true", "yes", "on"},
        face_tracking_sample_fps=max(0.5, min(5.0, float(_env_or_default("FACE_TRACKING_SAMPLE_FPS", "2.0")))),
        face_tracking_analysis_width=max(160, min(960, int(_env_or_default("FACE_TRACKING_ANALYSIS_WIDTH", "480")))),
        scheduler_timezone=_env_or_default("SMART_SCHEDULER_TIMEZONE", "Asia/Jakarta"),
        scheduler_prime_hours=_parse_prime_hours(_env_or_default("SMART_SCHEDULER_PRIME_HOURS", "12,18,20")),
        few_shot_top_clips_limit=max(0, min(5, int(_env_or_default("FEW_SHOT_TOP_CLIPS_LIMIT", "5")))),
        min_virality_score=max(0, min(100, int(_env_or_default("MIN_VIRALITY_SCORE", "70")))),
        enable_subtitle_learning=_env_or_default("ENABLE_SUBTITLE_LEARNING", "true").lower() in {"1", "true", "yes", "on"},
        enable_subtitle_llm_postcorrect=_env_or_default("ENABLE_SUBTITLE_LLM_POSTCORRECT", "true").lower() in {"1", "true", "yes", "on"},
        subtitle_auto_apply_threshold=max(1, min(10, int(_env_or_default("SUBTITLE_AUTO_APPLY_THRESHOLD", "2")))),
        subtitle_few_shot_limit=max(0, min(30, int(_env_or_default("SUBTITLE_FEW_SHOT_LIMIT", "10")))),
    )

    if require_cloud:
        missing = [
            env_name
            for env_name, val in (
                ("SUPABASE_URL", settings.supabase_url),
                ("SUPABASE_SERVICE_ROLE_KEY", settings.supabase_service_role_key),
                ("R2_ACCOUNT_ID", settings.r2_account_id),
                ("R2_ACCESS_KEY_ID", settings.r2_access_key_id),
                ("R2_SECRET_ACCESS_KEY", settings.r2_secret_access_key),
                ("R2_BUCKET_NAME", settings.r2_bucket_name),
                ("R2_PUBLIC_URL", settings.r2_public_url),
            )
            if not val
        ]
        if missing:
            raise ValueError(
                f"Cloud configuration environment variables required: {', '.join(missing)}"
            )

    return settings
