from collections import deque
from threading import Lock
from time import monotonic

from fastapi import HTTPException

_requests: dict[str, deque] = {}
_lock = Lock()


def check_reflect_limit(user_id: str):
    # ponytail: per-process limit for a single-worker launch; move to shared storage before scaling workers.
    now = monotonic()
    with _lock:
        for key in list(_requests):
            if not _requests[key] or _requests[key][-1] <= now - 3600:
                del _requests[key]
        if user_id not in _requests and len(_requests) >= 10000:
            raise HTTPException(503, 'Reflect is busy. Please try again later.')
        requests = _requests.setdefault(user_id, deque())
        while requests and requests[0] <= now - 3600:
            requests.popleft()
        if len(requests) >= 60:
            raise HTTPException(429, 'Reflect allows 60 messages per hour. Please try again later.', headers={'Retry-After': '60'})
        requests.append(now)


_login_attempts: dict[tuple[str, str], deque] = {}


def check_login_limit(username: str, client: str):
    """Bound the legacy password proxy per account and originating peer."""
    now = monotonic()
    with _lock:
        for key in list(_login_attempts):
            if _login_attempts[key][-1] <= now - 60:
                del _login_attempts[key]
        for kind, value, limit in (("peer", client, 30), ("name", username, 8)):
            key = (kind, value)
            if key not in _login_attempts and len(_login_attempts) >= 10000:
                raise HTTPException(503, "Sign-in is busy. Please try again later.")
            attempts = _login_attempts.setdefault(key, deque())
            while attempts and attempts[0] <= now - 60:
                attempts.popleft()
            if len(attempts) >= limit:
                raise HTTPException(429, "Too many sign-in attempts. Please wait a minute.",
                                    headers={"Retry-After": "60"})
            attempts.append(now)


_searches: dict[str, deque] = {}


def check_search_limit(user_id: str):
    """Limit repeated scans without keeping any query text. Single-worker deployment."""
    now = monotonic()
    with _lock:
        if len(_searches) >= 10000:
            for key in list(_searches):
                if _searches[key][-1] <= now - 60:
                    del _searches[key]
            if user_id not in _searches and len(_searches) >= 10000:
                raise HTTPException(503, "Search is busy. Please try again later.")
        attempts = _searches.setdefault(user_id, deque())
        while attempts and attempts[0] <= now - 60:
            attempts.popleft()
        if len(attempts) >= 60:
            raise HTTPException(429, "Please wait a minute before searching again.",
                                headers={"Retry-After": "60", "Cache-Control": "no-store"})
        attempts.append(now)
