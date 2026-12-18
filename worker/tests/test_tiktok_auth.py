from __future__ import annotations

from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from worker.scripts.tiktok_auth import (
    build_authorize_url,
    exchange_code_for_tokens,
    extract_code_and_state,
    generate_pkce_pair,
)


def test_generate_pkce_pair_and_authorize_url() -> None:
    verifier, challenge = generate_pkce_pair()
    assert len(verifier) >= 43
    assert len(challenge) >= 43
    assert verifier != challenge

    url = build_authorize_url(
        client_key="ck_test",
        redirect_uri="https://autoclip.example.com/tiktok/callback",
        scopes="user.info.basic,video.publish",
        state="state_123",
        code_challenge=challenge,
    )
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)
    assert parsed.netloc == "www.tiktok.com"
    assert qs["client_key"] == ["ck_test"]
    assert qs["redirect_uri"] == ["https://autoclip.example.com/tiktok/callback"]
    assert qs["state"] == ["state_123"]
    assert qs["code_challenge"] == [challenge]
    assert qs["code_challenge_method"] == ["S256"]


def test_extract_code_and_state_from_raw_and_url() -> None:
    assert extract_code_and_state("raw_code_abc") == ("raw_code_abc", None)
    assert extract_code_and_state(
        "https://autoclip.example.com/tiktok/callback?code=url_code_xyz&state=st_1"
    ) == ("url_code_xyz", "st_1")

    with pytest.raises(RuntimeError, match="access_denied"):
        extract_code_and_state(
            "https://autoclip.example.com/tiktok/callback?error=access_denied&error_description=Cancelled"
        )


def test_exchange_code_for_tokens_success() -> None:
    captured: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "access_token": "act_123",
                "refresh_token": "rft_456",
                "expires_in": 86400,
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        tokens = exchange_code_for_tokens(
            client_key="ck",
            client_secret="cs",
            redirect_uri="https://autoclip.example.com/tiktok/callback",
            code="auth_code",
            code_verifier="verifier_abc",
            http_client=client,
        )

    assert tokens["refresh_token"] == "rft_456"
    assert tokens["access_token"] == "act_123"
    assert "grant_type=authorization_code" in captured[0]
    assert "code_verifier=verifier_abc" in captured[0]
