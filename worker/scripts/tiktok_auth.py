from __future__ import annotations

import base64
import hashlib
import os
import secrets
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse

import httpx
from dotenv import load_dotenv

TIKTOK_AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/"
TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
DEFAULT_SCOPES = "user.info.basic,video.upload,video.publish,video.list"


def generate_pkce_pair() -> tuple[str, str]:
    """Generate a PKCE (code_verifier, code_challenge) pair using S256."""
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return verifier, challenge


def build_authorize_url(
    *,
    client_key: str,
    redirect_uri: str,
    scopes: str = DEFAULT_SCOPES,
    state: str,
    code_challenge: str,
) -> str:
    """Build the TikTok OAuth2 v2 authorization URL with PKCE."""
    params = {
        "client_key": client_key.strip(),
        "response_type": "code",
        "scope": scopes.strip(),
        "redirect_uri": redirect_uri.strip(),
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    return f"{TIKTOK_AUTHORIZE_URL}?{urlencode(params)}"


def extract_code_and_state(raw_input: str) -> tuple[str, str | None]:
    """Accept either a raw authorization code or a full callback URL."""
    cleaned = raw_input.strip()
    if not cleaned:
        raise ValueError("Authorization code or callback URL cannot be empty.")

    if cleaned.startswith(("http://", "https://")):
        parsed = urlparse(cleaned)
        query = parse_qs(parsed.query)
        if "error" in query:
            err = query["error"][0]
            desc = (query.get("error_description") or [""])[0]
            raise RuntimeError(f"TikTok returned OAuth error: {err} {desc}".strip())
        codes = query.get("code") or []
        if not codes or not codes[0].strip():
            raise ValueError("Callback URL does not contain a 'code' query parameter.")
        states = query.get("state") or []
        return codes[0].strip(), states[0].strip() if states else None

    return cleaned, None


def exchange_code_for_tokens(
    *,
    client_key: str,
    client_secret: str,
    redirect_uri: str,
    code: str,
    code_verifier: str,
    http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Exchange an authorization code for TikTok access_token and refresh_token."""
    data = {
        "client_key": client_key.strip(),
        "client_secret": client_secret.strip(),
        "code": code.strip(),
        "grant_type": "authorization_code",
        "redirect_uri": redirect_uri.strip(),
        "code_verifier": code_verifier,
    }
    headers = {"Content-Type": "application/x-www-form-urlencoded"}

    if http_client is not None:
        resp = http_client.post(TIKTOK_TOKEN_URL, headers=headers, data=data)
    else:
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(TIKTOK_TOKEN_URL, headers=headers, data=data)

    if resp.status_code >= 400:
        raise RuntimeError(f"TikTok token exchange failed (HTTP {resp.status_code}): {resp.text}")

    payload: dict[str, Any] = resp.json()
    if payload.get("error"):
        err = payload.get("error")
        desc = payload.get("error_description") or err
        raise RuntimeError(f"TikTok token exchange error ({err}: {desc})")

    if not payload.get("refresh_token"):
        raise RuntimeError("TikTok response did not include refresh_token.")

    return payload


def _prompt_with_env(label: str, env_name: str, *, default: str | None = None) -> str:
    env_val = (os.getenv(env_name) or "").strip()
    if env_val:
        print(f"Using {env_name} from environment.")
        return env_val
    suffix = f" [{default}]" if default else ""
    value = input(f"{label}{suffix}: ").strip()
    if not value and default:
        return default
    if not value:
        raise ValueError(f"{label} is required.")
    return value


def main() -> int:
    load_dotenv(override=False)

    print("=== AutoClip TikTok OAuth2 CLI ===")
    client_key = _prompt_with_env("TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_KEY")
    client_secret = _prompt_with_env("TIKTOK_CLIENT_SECRET", "TIKTOK_CLIENT_SECRET")
    redirect_uri = _prompt_with_env(
        "TikTok Redirect URI (e.g. https://your-app.vercel.app/tiktok/callback)",
        "TIKTOK_REDIRECT_URI",
    )
    scopes = _prompt_with_env("OAuth Scopes", "TIKTOK_SCOPES", default=DEFAULT_SCOPES)

    state = secrets.token_urlsafe(24)
    verifier, challenge = generate_pkce_pair()
    auth_url = build_authorize_url(
        client_key=client_key,
        redirect_uri=redirect_uri,
        scopes=scopes,
        state=state,
        code_challenge=challenge,
    )

    print("\n1) Open this URL in your browser and authorize AutoClip:\n")
    print(auth_url)
    print("\n2) After TikTok redirects to /tiktok/callback, paste the code OR full callback URL below.\n")

    raw_callback = input("Authorization code or Callback URL: ")
    code, returned_state = extract_code_and_state(raw_callback)
    if returned_state is not None and returned_state != state:
        raise RuntimeError("State mismatch! Aborting to prevent CSRF.")

    tokens = exchange_code_for_tokens(
        client_key=client_key,
        client_secret=client_secret,
        redirect_uri=redirect_uri,
        code=code,
        code_verifier=verifier,
    )

    print("\n=== Success! Add these to .env / GitHub Secrets ===\n")
    print(f"TIKTOK_CLIENT_KEY={client_key}")
    print(f"TIKTOK_CLIENT_SECRET={client_secret}")
    print(f"TIKTOK_REFRESH_TOKEN={tokens['refresh_token']}")
    if tokens.get("access_token"):
        print(f"# Optional initial access token (expires_in={tokens.get('expires_in')}s):")
        print(f"# TIKTOK_ACCESS_TOKEN={tokens['access_token']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
