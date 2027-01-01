from threading import Lock
from time import monotonic

import httpx
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import ExpiredSignatureError, InvalidTokenError, PyJWTError

from app.config import settings

_bearer = HTTPBearer()
_jwks: dict | None = None
_jwks_fetched_at = monotonic()
_jwks_lock = Lock()


def _get_jwks(kid: str | None = None) -> dict:
    global _jwks, _jwks_fetched_at
    with _jwks_lock:
        age = monotonic() - _jwks_fetched_at
        unknown_key = kid and _jwks and not any(key.get('kid') == kid for key in _jwks['keys'])
        # Refresh on rotation, rate-limited so arbitrary kids cannot hammer Supabase.
        if _jwks is not None and age < 600 and not (unknown_key and age >= 30):
            return _jwks
        response = httpx.get(
            f"{settings.supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json",
            timeout=10,
        )
        response.raise_for_status()
        jwks = response.json()
        if (
            not isinstance(jwks, dict)
            or not isinstance(jwks.get("keys"), list)
            or not jwks["keys"]
            or not all(isinstance(key, dict) for key in jwks["keys"])
        ):
            raise ValueError("Invalid JWKS response")
        _jwks = jwks
        _jwks_fetched_at = monotonic()
    return _jwks


def _verification_key(jwks: dict, kid: str | None):
    # Only public signing keys from this project's configured endpoint.
    # A legacy token without a key ID must have one unambiguous candidate.
    keys = [key for key in jwks['keys']
            if key.get('kty') == 'EC' and key.get('crv') == 'P-256'
            and key.get('use', 'sig') == 'sig' and key.get('alg', 'ES256') == 'ES256']
    if not keys:
        raise ValueError('No supported signing keys')
    if kid is not None:
        keys = [key for key in keys if key.get('kid') == kid]
    if len(keys) != 1:
        raise InvalidTokenError('Signing key unavailable')
    return jwt.PyJWK.from_dict(keys[0], algorithm='ES256').key


def verify_token(credentials: HTTPAuthorizationCredentials = Depends(_bearer)) -> str:
    try:
        header = jwt.get_unverified_header(credentials.credentials)
        if header.get('alg') != 'ES256':
            raise InvalidTokenError('Unsupported signing algorithm')
    except (PyJWTError, ValueError, TypeError) as exc:
        raise HTTPException(status_code=401, detail='Invalid token') from exc
    try:
        kid = header.get('kid')
        key = _verification_key(_get_jwks(kid), kid)
    except InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail='Invalid token') from exc
    except (httpx.HTTPError, PyJWTError, ValueError, TypeError) as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Auth service unavailable") from exc

    try:
        payload = jwt.decode(
            credentials.credentials,
            key,
            algorithms=["ES256"],
            audience="authenticated",
            issuer=f"{settings.supabase_url.rstrip('/')}/auth/v1",
            options={"require": ["exp", "aud", "iss", "sub"]},
        )
    except ExpiredSignatureError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token expired")
    except (PyJWTError, ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    user_id: str | None = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing sub claim")

    return user_id
