from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from worker.config import Settings


class R2StorageError(RuntimeError):
    """Raised when a Cloudflare R2 S3 API operation fails."""


@dataclass(frozen=True)
class R2UploadResult:
    """Result returned after uploading a media object to Cloudflare R2."""

    object_key: str
    public_url: str


def build_clip_object_key(
    video_id: str,
    clip_rank: int,
    *,
    suffix: str = "",
    ext: str = ".mp4",
) -> str:
    """Build a deterministic Cloudflare R2 object key for a rendered clip asset."""
    clean_vid = video_id.strip()
    if not clean_vid:
        raise ValueError("video_id must not be empty.")
    clean_suffix = f"_{suffix.strip()}" if suffix.strip() else ""
    clean_ext = ext if ext.startswith(".") else f".{ext}"
    return f"clips/{clean_vid}/clip_{clip_rank}{clean_suffix}{clean_ext}"


def build_clip_thumbnail_key(video_id: str, clip_rank: int, *, suffix: str = "") -> str:
    """Build a deterministic Cloudflare R2 object key for a clip's JPEG thumbnail."""
    thumb_suffix = f"{suffix.strip()}_thumb" if suffix.strip() else "thumb"
    return build_clip_object_key(video_id, clip_rank, suffix=thumb_suffix, ext=".jpg")


def _normalize_key(object_key: str) -> str:
    normalized = object_key.strip().lstrip("/")
    if not normalized:
        raise ValueError("object_key must not be empty.")
    return normalized


class R2Storage:
    """S3-compatible Cloudflare R2 storage client for uploading and deleting clips."""

    def __init__(
        self,
        *,
        account_id: str,
        access_key_id: str,
        secret_access_key: str,
        bucket_name: str,
        public_url: str,
        s3_client: Any = None,
    ) -> None:
        if not all((account_id, access_key_id, secret_access_key, bucket_name, public_url)):
            raise ValueError("All Cloudflare R2 configuration parameters are required.")

        self.account_id = account_id.strip()
        self.bucket_name = bucket_name.strip()
        self.public_url = public_url.strip().rstrip("/")
        self._client = s3_client or boto3.client(
            "s3",
            endpoint_url=f"https://{self.account_id}.r2.cloudflarestorage.com",
            aws_access_key_id=access_key_id.strip(),
            aws_secret_access_key=secret_access_key.strip(),
            region_name="auto",
            config=Config(signature_version="s3v4"),
        )

    @classmethod
    def from_settings(cls, settings: Settings, *, s3_client: Any = None) -> R2Storage:
        """Construct an R2Storage instance from worker Settings."""
        if not settings.has_r2_config:
            raise ValueError("Incomplete Cloudflare R2 configuration in Settings.")
        return cls(
            account_id=settings.r2_account_id or "",
            access_key_id=settings.r2_access_key_id or "",
            secret_access_key=settings.r2_secret_access_key or "",
            bucket_name=settings.r2_bucket_name or "",
            public_url=settings.r2_public_url or "",
            s3_client=s3_client,
        )

    def get_public_url(self, object_key: str) -> str:
        """Build the public CDN URL for a given R2 object key."""
        normalized = _normalize_key(object_key)
        return f"{self.public_url}/{normalized}"

    def upload_mp4(
        self,
        file_path: Path,
        object_key: str,
        *,
        content_type: str = "video/mp4",
    ) -> R2UploadResult:
        """Upload a local MP4 file to Cloudflare R2 and return its key and public URL."""
        if not file_path.exists() or not file_path.is_file():
            raise FileNotFoundError(f"Clip file not found for upload: {file_path}")

        normalized = _normalize_key(object_key)
        try:
            self._client.upload_file(
                str(file_path),
                self.bucket_name,
                normalized,
                ExtraArgs={"ContentType": content_type},
            )
        except (BotoCoreError, ClientError) as exc:
            raise R2StorageError(f"Failed to upload '{normalized}' to R2: {exc}") from exc

        return R2UploadResult(
            object_key=normalized,
            public_url=self.get_public_url(normalized),
        )

    def upload_jpeg(self, file_path: Path, object_key: str) -> R2UploadResult:
        """Upload a local JPEG thumbnail to Cloudflare R2 and return its key and public URL."""
        return self.upload_mp4(file_path, object_key, content_type="image/jpeg")

    def download_mp4(self, object_key: str, dest_path: Path) -> Path:
        """Download an MP4 object from Cloudflare R2 to a local path."""
        normalized = _normalize_key(object_key)
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        try:
            self._client.download_file(self.bucket_name, normalized, str(dest_path))
        except (BotoCoreError, ClientError) as exc:
            raise R2StorageError(f"Failed to download '{normalized}' from R2: {exc}") from exc
        return dest_path

    def delete_object(self, object_key: str) -> None:
        """Delete a single object from Cloudflare R2."""
        normalized = _normalize_key(object_key)
        try:
            self._client.delete_object(Bucket=self.bucket_name, Key=normalized)
        except (BotoCoreError, ClientError) as exc:
            raise R2StorageError(f"Failed to delete '{normalized}' from R2: {exc}") from exc

    def delete_objects(self, object_keys: Sequence[str]) -> list[str]:
        """Batch-delete multiple objects from Cloudflare R2 and return deleted keys."""
        unique_keys = list(dict.fromkeys(_normalize_key(k) for k in object_keys if k and k.strip()))
        if not unique_keys:
            return []

        try:
            response = self._client.delete_objects(
                Bucket=self.bucket_name,
                Delete={"Objects": [{"Key": key} for key in unique_keys], "Quiet": False},
            )
        except (BotoCoreError, ClientError) as exc:
            raise R2StorageError(f"Failed to batch-delete R2 objects: {exc}") from exc

        errors = response.get("Errors") or []
        if errors:
            raise R2StorageError(f"R2 batch delete returned errors: {errors}")

        return unique_keys

    def object_exists(self, object_key: str) -> bool:
        """Check whether an object exists in the configured Cloudflare R2 bucket."""
        normalized = _normalize_key(object_key)
        try:
            self._client.head_object(Bucket=self.bucket_name, Key=normalized)
            return True
        except ClientError as exc:
            err_code = str(exc.response.get("Error", {}).get("Code", ""))
            status_code = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
            if err_code in {"404", "NoSuchKey", "NotFound"} or status_code == 404:
                return False
            raise R2StorageError(f"Failed to inspect '{normalized}' in R2: {exc}") from exc
        except BotoCoreError as exc:
            raise R2StorageError(f"Failed to inspect '{normalized}' in R2: {exc}") from exc
