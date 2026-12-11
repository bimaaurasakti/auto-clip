from __future__ import annotations

import html
from typing import Any, Callable

import httpx

from worker.publishers.models import http_client_scope


class TelegramBotError(RuntimeError):
    """Raised when Telegram Bot API returns an unexpected error."""


def _telegram_api_url(bot_token: str, method: str) -> str:
    return f"https://api.telegram.org/bot{bot_token.strip()}/{method}"


def _build_clip_caption(clip: dict[str, Any]) -> str:
    title = html.escape(str(clip.get("yt_title") or "Klip Baru Siap Review"))
    hook = html.escape(str(clip.get("hook_text") or ""))
    start = float(clip.get("start_time") or 0.0)
    end = float(clip.get("end_time") or 0.0)
    duration = max(0.0, end - start)
    lines = [f"<b>{title}</b>"]
    if hook:
        lines.append(f"Hook: <i>{hook}</i>")
    lines.append(f"Durasi: {duration:.1f}s ({start:.1f}s – {end:.1f}s)")
    if clip.get("video_url"):
        lines.append(f"<a href=\"{html.escape(str(clip['video_url']))}\">Buka Video R2</a>")
    return "\n".join(lines)


def _build_inline_keyboard(clip_id: str) -> dict[str, Any]:
    return {
        "inline_keyboard": [
            [
                {"text": "✅ Approve & Publish", "callback_data": f"approve:{clip_id}"},
                {"text": "🗑️ Reject", "callback_data": f"reject:{clip_id}"},
            ]
        ]
    }


def send_clip_preview(
    clip: dict[str, Any],
    *,
    bot_token: str,
    chat_id: str,
    http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Send a clip video preview with inline Approve/Reject buttons to Telegram."""
    clip_id = str(clip["id"])
    caption = _build_clip_caption(clip)
    reply_markup = _build_inline_keyboard(clip_id)
    video_url = str(clip.get("video_url") or "").strip()

    with http_client_scope(http_client, timeout=30.0) as client:
        if video_url:
            resp = client.post(
                _telegram_api_url(bot_token, "sendVideo"),
                json={
                    "chat_id": str(chat_id),
                    "video": video_url,
                    "caption": caption,
                    "parse_mode": "HTML",
                    "reply_markup": reply_markup,
                },
            )
            if resp.is_success:
                return resp.json()

        msg_resp = client.post(
            _telegram_api_url(bot_token, "sendMessage"),
            json={
                "chat_id": str(chat_id),
                "text": caption,
                "parse_mode": "HTML",
                "disable_web_page_preview": False,
                "reply_markup": reply_markup,
            },
        )
        if not msg_resp.is_success:
            raise TelegramBotError(
                f"Telegram sendMessage failed ({msg_resp.status_code}): {msg_resp.text}"
            )
        return msg_resp.json()


def answer_callback_query(
    callback_query_id: str,
    *,
    text: str,
    bot_token: str,
    http_client: httpx.Client | None = None,
) -> None:
    with http_client_scope(http_client, timeout=15.0) as client:
        client.post(
            _telegram_api_url(bot_token, "answerCallbackQuery"),
            json={"callback_query_id": callback_query_id, "text": text},
        )


def process_callback_query(
    callback_query: dict[str, Any],
    *,
    repo: Any,
    storage: Any = None,
    trigger_publish_fn: Callable[[str], Any] | None = None,
    bot_token: str,
    http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Handle an inline Approve/Reject callback_query from Telegram."""
    cb_id = str(callback_query.get("id") or "")
    data = str(callback_query.get("data") or "")

    if ":" not in data:
        if cb_id:
            answer_callback_query(cb_id, text="Aksi tidak dikenali.", bot_token=bot_token, http_client=http_client)
        return {"action": "ignored", "reason": "invalid_callback_data"}

    action, clip_id = data.split(":", 1)
    action = action.strip().lower()
    clip_id = clip_id.strip()

    clip = repo.get_clip(clip_id)
    if not clip:
        if cb_id:
            answer_callback_query(cb_id, text="Klip tidak ditemukan.", bot_token=bot_token, http_client=http_client)
        return {"action": "ignored", "clip_id": clip_id, "reason": "not_found"}

    status = str(clip.get("validation_status") or "")
    if status not in {"PENDING_REVIEW", "PARTIAL_FAILED"}:
        if cb_id:
            answer_callback_query(cb_id, text=f"Status klip sudah {status}.", bot_token=bot_token, http_client=http_client)
        return {"action": "ignored", "clip_id": clip_id, "reason": f"status_{status}"}

    if action == "approve":
        repo.update_clip(clip_id, {"validation_status": "PUBLISHING"})
        if trigger_publish_fn is not None:
            trigger_publish_fn(clip_id)
        if cb_id:
            answer_callback_query(cb_id, text="Disetujui! Memicu publikasi...", bot_token=bot_token, http_client=http_client)
        return {"action": "approve", "clip_id": clip_id}

    if action == "reject":
        r2_key = str(clip.get("r2_object_key") or "").strip()
        if r2_key and storage is not None:
            storage.delete_object(r2_key)
        repo.update_clip(clip_id, {"validation_status": "REJECTED"})
        if cb_id:
            answer_callback_query(cb_id, text="Klip ditolak & file R2 dihapus.", bot_token=bot_token, http_client=http_client)
        return {"action": "reject", "clip_id": clip_id}

    if cb_id:
        answer_callback_query(cb_id, text="Aksi tidak didukung.", bot_token=bot_token, http_client=http_client)
    return {"action": "ignored", "clip_id": clip_id, "reason": "unknown_action"}
