"""Disposable legacy identity for operator-run smoke checks only. Never imported by the API."""
from contextlib import contextmanager
import secrets
from uuid import UUID, uuid4

import httpx

from app.config import settings


@contextmanager
def temporary_account():
    username = "beta_" + uuid4().hex[:16]
    email = f"{username}@users.mirra.local"
    password = secrets.token_urlsafe(24)
    url = settings.supabase_url.rstrip("/") + "/auth/v1/admin/users"
    headers = {"apikey": settings.supabase_service_role_key}
    if not settings.supabase_service_role_key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {settings.supabase_service_role_key}"
    created = httpx.post(url, headers=headers, timeout=30, json={
        "email": email, "password": password, "email_confirm": True, "user_metadata": {"username": username},
    })
    created.raise_for_status()
    user_id = str(UUID(created.json()["id"]))
    # Never accept a cleanup target from a Mirra server or caller.
    target = f"{url}/{user_id}"
    # A transient verification outage must not turn into an unverified delete.
    # Retry the read once. Do not repeat account creation.
    for attempt in range(2):
        try:
            account = httpx.get(target, headers=headers, timeout=30)
            account.raise_for_status()
            break
        except httpx.HTTPError as exc:
            if not attempt and (isinstance(exc, httpx.TransportError) or
                                isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code >= 500):
                continue
            exc.add_note("Temporary identity was created but not verified. Reconcile it in the test project's auth audit log.")
            raise
    if account.json().get("id") != user_id or account.json().get("email") != email:
        raise RuntimeError("Refusing cleanup: account does not match this run's temporary test email")
    try:
        yield username, password, user_id
    finally:
        httpx.delete(target, headers=headers, timeout=30).raise_for_status()
        print("PASS temporary test account cleanup", flush=True)
