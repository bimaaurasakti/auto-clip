import json
from unittest.mock import MagicMock

import httpx

from worker.utils.telegram_bot import process_callback_query, send_clip_preview


def test_send_clip_preview_sends_video_with_inline_approve_reject_buttons() -> None:
    captured: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(
            {
                "url": str(request.url),
                "body": json.loads(request.content.decode("utf-8")),
            }
        )
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 42}})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    res = send_clip_preview(
        {
            "id": "clip-123",
            "video_url": "https://pub-demo.r2.dev/clips/vid/clip_1.mp4",
            "yt_title": "Judul Klip Menarik #Shorts",
            "hook_text": "Fakta mengejutkan!",
            "start_time": 10.0,
            "end_time": 42.0,
        },
        bot_token="123:abc",
        chat_id="999888",
        http_client=client,
    )

    assert res["ok"] is True
    assert len(captured) == 1
    assert captured[0]["url"].endswith("/bot123:abc/sendVideo")
    body = captured[0]["body"]
    assert body["chat_id"] == "999888"
    assert body["video"] == "https://pub-demo.r2.dev/clips/vid/clip_1.mp4"
    buttons = body["reply_markup"]["inline_keyboard"][0]
    assert buttons[0]["callback_data"] == "approve:clip-123"
    assert buttons[1]["callback_data"] == "reject:clip-123"


def test_send_clip_preview_falls_back_to_send_message_when_send_video_fails() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path.endswith("/sendVideo"):
            return httpx.Response(400, json={"ok": False, "description": "wrong file"})
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 43}})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    res = send_clip_preview(
        {"id": "clip-123", "video_url": "https://pub-demo.r2.dev/clip.mp4"},
        bot_token="123:abc",
        chat_id="999888",
        http_client=client,
    )

    assert res["ok"] is True
    assert calls == ["/bot123:abc/sendVideo", "/bot123:abc/sendMessage"]


def test_process_callback_query_approve_and_reject() -> None:
    answered: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        answered.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"ok": True})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": "clip-1",
        "r2_object_key": "clips/vid/clip_1.mp4",
        "validation_status": "PENDING_REVIEW",
    }
    storage = MagicMock()
    publish_trigger = MagicMock()

    approve_res = process_callback_query(
        {"id": "cb-1", "data": "approve:clip-1"},
        repo=repo,
        storage=storage,
        trigger_publish_fn=publish_trigger,
        bot_token="123:abc",
        http_client=client,
    )
    assert approve_res["action"] == "approve"
    repo.update_clip.assert_called_with("clip-1", {"validation_status": "PUBLISHING"})
    publish_trigger.assert_called_once_with("clip-1")

    reject_res = process_callback_query(
        {"id": "cb-2", "data": "reject:clip-1"},
        repo=repo,
        storage=storage,
        bot_token="123:abc",
        http_client=client,
    )
    assert reject_res["action"] == "reject"
    storage.delete_object.assert_called_once_with("clips/vid/clip_1.mp4")
    repo.update_clip.assert_called_with("clip-1", {"validation_status": "REJECTED"})
    assert len(answered) == 2
