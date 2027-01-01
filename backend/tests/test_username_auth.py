from unittest.mock import MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient
import jwt

from app.main import app


SESSION = {
    "access_token": "access-token",
    "refresh_token": "refresh-token",
    "expires_in": 3600,
    "token_type": "bearer",
    "user": {"id": "user-1", "user_metadata": {"username": "maya"}},
}

SERVICE_ROLE_KEY = jwt.encode({"role": "service_role"}, "service-role-fixture-key-for-tests-only", algorithm="HS256")


def _response(status_code: int, body: dict | None = None) -> MagicMock:
    response = MagicMock()
    response.status_code = status_code
    response.json.return_value = body or {}
    return response


def test_retired_signup_cannot_mint_a_session_or_create_an_admin_user():
    with patch("app.main.httpx.post") as post:
        for payload in ({}, {"username": "maya", "password": "secret123"},
                        {"email": "maya@example.org", "password": "secret123", "email_confirm": True}):
            response = TestClient(app).post("/auth/username/sign-up", json=payload)
            assert response.status_code == 410
            assert "verified email" in response.json()["detail"]
            assert "access_token" not in response.json()
        post.assert_not_called()


@pytest.mark.parametrize("override", [
    {"mailer_autoconfirm": True}, {"mailer_autoconfirm": None}, {"disable_signup": True},
    {"disable_signup": None}, {"external": {"email": False}}, {"external": None},
])
def test_email_signup_fails_closed(override):
    config = {"external": {"email": True}, "disable_signup": False, "mailer_autoconfirm": False}
    with patch("app.main.httpx.get", return_value=_response(200, config | override)):
        assert TestClient(app).get("/auth/status").json()["email_signup_ready"] is False


def test_auth_provider_outage_never_enables_signup():
    with patch("app.main.httpx.get", side_effect=httpx.ConnectError("Offline")):
        assert TestClient(app).get("/auth/status").json()["email_signup_ready"] is False
    with patch("app.main.httpx.post", side_effect=httpx.ConnectError("Offline")):
        result = TestClient(app).post("/auth/username/sign-in", json={"username": "maya", "password": "secret123"})
        assert result.status_code == 503


def test_username_sign_in_exchanges_internal_email_for_session():
    with patch("app.main.httpx.post", return_value=_response(200, SESSION)) as post:
        r = TestClient(app).post(
            "/auth/username/sign-in",
            json={"username": "Maya", "password": "secret123"},
        )

    assert r.status_code == 200
    assert r.json()["refresh_token"] == "refresh-token"
    assert post.call_args.kwargs["json"] == {
        "email": "maya@users.mirra.local",
        "password": "secret123",
    }


def test_username_sign_in_rejects_bad_credentials():
    with patch("app.main.httpx.post", return_value=_response(400)):
        r = TestClient(app).post(
            "/auth/username/sign-in",
            json={"username": "maya", "password": "wrong123"},
        )
    assert r.status_code == 401
    assert r.json()["detail"] == "Invalid username or password"


def test_auth_status_reports_google_and_username_readiness(monkeypatch):
    monkeypatch.setattr("app.main.settings.supabase_service_role_key", SERVICE_ROLE_KEY)
    settings = {
        "external": {"email": True, "google": True},
        "disable_signup": False,
        "mailer_autoconfirm": False,
    }
    with patch("app.main.httpx.get", return_value=_response(200, settings)):
        r = TestClient(app).get("/auth/status")

    assert r.status_code == 200
    assert r.json() == {
        "email_signup_ready": True,
        "username_password_ready": True,
        "google_enabled": True,
        "email_enabled": True,
        "signup_disabled": False,
    }


def test_auth_status_reports_missing_service_role_key(monkeypatch):
    monkeypatch.setattr("app.main.settings.supabase_service_role_key", "not-a-jwt")
    with patch("app.main.httpx.get", return_value=_response(200, {"external": {"google": False}})):
        r = TestClient(app).get("/auth/status")

    assert r.status_code == 200
    assert r.json()["username_password_ready"] is False
    assert r.json()["google_enabled"] is False


def test_auth_status_accepts_modern_secret_key(monkeypatch):
    monkeypatch.setattr("app.main.settings.supabase_service_role_key", "sb_secret_example")
    with patch("app.main.httpx.get", return_value=_response(200, {"external": {"google": False}})):
        r = TestClient(app).get("/auth/status")

    assert r.status_code == 200
    assert r.json()["username_password_ready"] is True


def test_legacy_limit_is_case_insensitive_and_expires(monkeypatch):
    from app import rate_limit
    monkeypatch.setattr(rate_limit, "_login_attempts", {})
    monkeypatch.setattr(rate_limit, "monotonic", lambda: 1)
    client = TestClient(app)
    with patch("app.main.httpx.post", return_value=_response(400)) as post:
        def attempt(name):
            return client.post("/auth/username/sign-in", json={"username": name, "password": "invalid"})

        for _ in range(8):
            assert attempt("Test_Name").status_code == 401
        assert attempt("test_name").status_code == 429
        assert post.call_count == 8
        assert attempt("separate").status_code == 401
        monkeypatch.setattr(rate_limit, "monotonic", lambda: 62)
        assert attempt("test_name").status_code == 401
