from pathlib import Path
from botocore.exceptions import ClientError
import pytest

from worker.config import Settings
from worker.utils.r2_storage import (
    R2Storage,
    R2StorageError,
    R2UploadResult,
    build_clip_object_key,
)


class FakeS3Client:
    def __init__(self) -> None:
        self.uploads: list[tuple[str, str, str, dict]] = []
        self.deleted_single: list[tuple[str, str]] = []
        self.deleted_batch: list[tuple[str, list[str]]] = []
        self.stored_keys: set[str] = set()
        self.fail_on_upload: Exception | None = None
        self.fail_on_download: Exception | None = None
        self.fail_on_delete: Exception | None = None
        self.head_error: Exception | None = None
        self.downloads: list[tuple[str, str, str]] = []
        self.download_payload: bytes = b"downloaded-mp4-bytes"

    def upload_file(self, filename: str, bucket: str, key: str, ExtraArgs: dict | None = None) -> None:
        if self.fail_on_upload:
            raise self.fail_on_upload
        self.uploads.append((filename, bucket, key, ExtraArgs or {}))
        self.stored_keys.add(key)

    def delete_object(self, *, Bucket: str, Key: str) -> dict:
        if self.fail_on_delete:
            raise self.fail_on_delete
        self.deleted_single.append((Bucket, Key))
        self.stored_keys.discard(Key)
        return {}

    def delete_objects(self, *, Bucket: str, Delete: dict) -> dict:
        keys = [obj["Key"] for obj in Delete["Objects"]]
        self.deleted_batch.append((Bucket, keys))
        for key in keys:
            self.stored_keys.discard(key)
        return {"Deleted": [{"Key": k} for k in keys]}

    def head_object(self, *, Bucket: str, Key: str) -> dict:
        if self.head_error:
            raise self.head_error
        if Key not in self.stored_keys:
            raise ClientError(
                {"Error": {"Code": "404", "Message": "Not Found"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
                "HeadObject",
            )
        return {"ContentLength": 123}

    def download_file(self, bucket: str, key: str, filename: str) -> None:
        if self.fail_on_download:
            raise self.fail_on_download
        self.downloads.append((bucket, key, filename))
        Path(filename).write_bytes(self.download_payload)


def _make_storage(fake: FakeS3Client | None = None) -> tuple[R2Storage, FakeS3Client]:
    client = fake or FakeS3Client()
    storage = R2Storage(
        account_id="acc123",
        access_key_id="ak",
        secret_access_key="sk",
        bucket_name="autoclip-bucket",
        public_url="https://cdn.example.com/",
        s3_client=client,
    )
    return storage, client


def test_build_clip_object_key_and_public_url() -> None:
    key = build_clip_object_key("dQw4w9WgXcQ", 2)
    assert key == "clips/dQw4w9WgXcQ/clip_2.mp4"

    storage, _ = _make_storage()
    assert storage.get_public_url(f"/{key}") == "https://cdn.example.com/clips/dQw4w9WgXcQ/clip_2.mp4"


def test_upload_mp4_uploads_with_video_content_type_and_returns_result(tmp_path: Path) -> None:
    clip_file = tmp_path / "clip_1.mp4"
    clip_file.write_bytes(b"fake-mp4-data")
    storage, fake = _make_storage()

    result = storage.upload_mp4(clip_file, "clips/vid1/clip_1.mp4")

    assert isinstance(result, R2UploadResult)
    assert result.object_key == "clips/vid1/clip_1.mp4"
    assert result.public_url == "https://cdn.example.com/clips/vid1/clip_1.mp4"
    assert len(fake.uploads) == 1
    filename, bucket, key, extra = fake.uploads[0]
    assert filename == str(clip_file)
    assert bucket == "autoclip-bucket"
    assert key == "clips/vid1/clip_1.mp4"
    assert extra == {"ContentType": "video/mp4"}


def test_upload_mp4_raises_on_missing_file_and_wraps_boto_errors(tmp_path: Path) -> None:
    storage, fake = _make_storage()
    missing = tmp_path / "missing.mp4"

    with pytest.raises(FileNotFoundError):
        storage.upload_mp4(missing, "clips/vid1/clip_1.mp4")

    existing = tmp_path / "clip.mp4"
    existing.write_bytes(b"mp4")
    fake.fail_on_upload = ClientError(
        {"Error": {"Code": "AccessDenied", "Message": "Denied"}},
        "PutObject",
    )

    with pytest.raises(R2StorageError, match="AccessDenied"):
        storage.upload_mp4(existing, "clips/vid1/clip_1.mp4")


def test_delete_object_and_batch_delete_and_exists(tmp_path: Path) -> None:
    clip_file = tmp_path / "clip_1.mp4"
    clip_file.write_bytes(b"mp4")
    storage, fake = _make_storage()

    storage.upload_mp4(clip_file, "clips/vid1/clip_1.mp4")
    assert storage.object_exists("clips/vid1/clip_1.mp4") is True

    storage.delete_object("/clips/vid1/clip_1.mp4")
    assert fake.deleted_single == [("autoclip-bucket", "clips/vid1/clip_1.mp4")]
    assert storage.object_exists("clips/vid1/clip_1.mp4") is False

    fake.stored_keys.update({"clips/a.mp4", "clips/b.mp4"})
    deleted = storage.delete_objects(["clips/a.mp4", "/clips/b.mp4", "clips/a.mp4"])
    assert deleted == ["clips/a.mp4", "clips/b.mp4"]
    assert storage.delete_objects([]) == []


def test_from_settings_constructs_boto3_client_with_r2_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict = {}

    def fake_boto3_client(service_name: str, **kwargs):
        captured["service_name"] = service_name
        captured["kwargs"] = kwargs
        return FakeS3Client()

    monkeypatch.setattr("worker.utils.r2_storage.boto3.client", fake_boto3_client)

    settings = Settings(
        gemini_api_key="g",
        model_stage1="m1",
        model_stage2="m2",
        model_stage3="m3",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=Path("./tmp_media"),
        output_dir=Path("./output_clips"),
        r2_account_id="acct-99",
        r2_access_key_id="key-id",
        r2_secret_access_key="secret",
        r2_bucket_name="my-bucket",
        r2_public_url="https://pub.example.com/",
    )

    storage = R2Storage.from_settings(settings)

    assert captured["service_name"] == "s3"
    assert captured["kwargs"]["endpoint_url"] == "https://acct-99.r2.cloudflarestorage.com"
    assert captured["kwargs"]["region_name"] == "auto"
    assert captured["kwargs"]["aws_access_key_id"] == "key-id"
    assert captured["kwargs"]["aws_secret_access_key"] == "secret"
    assert storage.bucket_name == "my-bucket"
    assert storage.public_url == "https://pub.example.com"


def test_download_mp4_creates_parent_and_wraps_errors(tmp_path: Path) -> None:
    storage, fake = _make_storage()
    dest = tmp_path / "nested" / "clip_1.mp4"

    result = storage.download_mp4("/clips/vid1/clip_1.mp4", dest)

    assert result == dest
    assert dest.read_bytes() == b"downloaded-mp4-bytes"
    assert fake.downloads == [("autoclip-bucket", "clips/vid1/clip_1.mp4", str(dest))]

    fake.fail_on_download = ClientError(
        {"Error": {"Code": "NoSuchKey", "Message": "Not found"}},
        "GetObject",
    )
    with pytest.raises(R2StorageError, match="NoSuchKey"):
        storage.download_mp4("clips/vid1/missing.mp4", tmp_path / "missing.mp4")


def test_build_clip_thumbnail_key_and_upload_jpeg(tmp_path: Path) -> None:
    from worker.utils.r2_storage import build_clip_thumbnail_key

    assert build_clip_thumbnail_key("dQw4w9WgXcQ", 2) == "clips/dQw4w9WgXcQ/clip_2_thumb.jpg"
    assert build_clip_thumbnail_key("dQw4w9WgXcQ", 2, suffix="rerender") == "clips/dQw4w9WgXcQ/clip_2_rerender_thumb.jpg"

    thumb_file = tmp_path / "thumb.jpg"
    thumb_file.write_bytes(b"\xff\xd8\xff")
    storage, fake = _make_storage()

    result = storage.upload_jpeg(thumb_file, "clips/vid1/clip_1_thumb.jpg")
    assert result.object_key == "clips/vid1/clip_1_thumb.jpg"
    assert result.public_url == "https://cdn.example.com/clips/vid1/clip_1_thumb.jpg"
    assert fake.uploads[-1][3] == {"ContentType": "image/jpeg"}
