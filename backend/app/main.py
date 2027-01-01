import logging
import traceback
from hashlib import sha256
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from threading import Lock, BoundedSemaphore
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
import httpx
import jwt
from supabase import Client

from app.auth import verify_token
from app.config import settings
from app.conversation_search import router as search_router
from app.dashboard import build_profile_summary, build_progress, enrich_debrief_row, fallback_reflection
from app.db import get_db
from app.models.account import AccountExport
from app.models.auth import UsernameAuthRequest, UsernameAuthResponse
from app.models.dashboard import ProfileSummary, ProgressResponse, ReflectRequest, ReflectResponse
from app.models.debrief import Debrief, SessionResponse
from app.models.settings import UserSettings, UserSettingsUpdate
from app.reflection import generate_reflection
from app.rate_limit import check_login_limit, check_reflect_limit
from app.pipeline import coordinator
from app.pipeline.transcription import TranscriptionInputTooLarge
from app.recording_jobs import RecordingJobs, RecordingUpload, recording_key, UPLOAD_CHUNK_BYTES, SUPPORTED_AUDIO_TYPES
from app.pipeline.cancellation import (
    cancel_recording, check_cancelled, set_reflection_context, track_recording, track_reflection,
)
from app.usage import complete_recording, get_usage
from app.user_settings import fetch_user_settings, save_user_settings

recording_jobs = RecordingJobs(settings.recording_storage_dir)


@asynccontextmanager
async def lifespan(_app):
    recording_jobs.start(_run_recording_job)
    yield
    recording_jobs.stop()


app = FastAPI(title="Mirra Backend", lifespan=lifespan)
app.include_router(search_router)

USERNAME_CHARS = set("abcdefghijklmnopqrstuvwxyz0123456789_")

logger = logging.getLogger(__name__)

_session_lock = Lock()
_processing_sessions: set[str] = set()
# Silero's shared model has mutable inference state. Serialize processing to keep it correct
# and bound decoded-audio memory; the durable app queue retries a busy server automatically.
_pipeline_slot = BoundedSemaphore(1)


# Starlette's default 500 handler returns a plain-text body, which breaks clients that assume
# every response is JSON (e.g. the app's parseResponse). Route unhandled exceptions through JSON too.
#
# This has to be HTTP middleware, not @app.exception_handler(Exception): Starlette routes the
# Exception/500 handler key to ServerErrorMiddleware, which always sits outermost, outside
# CORSMiddleware, so a JSONResponse returned from there would skip CORS header injection and get
# blocked by browsers. Starlette's add_middleware() prepends (each new call becomes the new
# outermost layer), so registering this middleware *before* CORSMiddleware puts CORS on the
# outside, letting its response pass back through CORSMiddleware's header injection normally.
@app.middleware("http")
async def catch_unhandled_exceptions(request: Request, call_next):
    try:
        response = await call_next(request)
    except Exception as exc:
        # Provider/validation exception messages can contain conversation content. Keep stack
        # locations and the exception type, never its message, body or request credentials.
        logger.error("Unhandled %s on %s %s\n%s", type(exc).__name__, request.method, request.url.path,
                     ''.join(traceback.format_tb(exc.__traceback__)))
        response = JSONResponse(status_code=500, content={"detail": "Internal server error"})
    # Do not let a browser or native URL cache retain account data or an
    # authentication response after deletion or a change of account.
    if "authorization" in request.headers or request.url.path.startswith("/auth/"):
        response.headers["Cache-Control"] = "private, no-store"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    # Auth is Bearer-token only, never cookies, so there's nothing that needs a credentialed
    # CORS request; keeping this False means a wildcard origin can't be paired with reflected
    # credentials (Starlette would otherwise echo the caller's Origin back).
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    return {"status": "ok"}


# One process owns the spool. Serialize upload admission with account deletion
# per owner, without holding the worker's filesystem lock during network I/O.
_admission_locks = tuple(Lock() for _ in range(128))


def _admission_lock(owner: str):
    return _admission_locks[hash(owner) % len(_admission_locks)]


@app.get('/ready')
def ready(db: Client = Depends(get_db)):
    try:
        if settings.environment == 'production' and not recording_jobs.available():
            raise ValueError('Recording storage is unavailable')
        if not settings.openai_api_key:
            raise ValueError('Missing AI credential')
        db.table('debrief_deletions').select('debrief_id').limit(0).execute()
        db.table('user_settings').select('coaching_goal').limit(0).execute()
        if not db.rpc('recording_uploads_ready').execute().data:
            raise ValueError('Missing long-recording migration')
        # Exercise PostgREST's schema cache and grant with an empty cursor range.
        # This reads no customer rows and requires no extra readiness RPC.
        zero = '00000000-0000-0000-0000-000000000000'
        boundary = '1970-01-01T00:00:00Z'
        db.rpc('search_conversations', {'owner_id': zero, 'terms': ['ready'], 'source_filter': 'debrief',
                                        'since_at': boundary, 'before_at': boundary, 'before_id': zero}).execute()
    except Exception:
        return JSONResponse(status_code=503, content={'status': 'not_ready'})
    # Compare releases without echoing the configured URL or any credentials.
    # This is a consistency check, not a replacement for token verification.
    return {
        'status': 'ready',
        'auth_project': sha256(settings.supabase_url.rstrip('/').encode()).hexdigest(),
        'monthly_debrief_limit': settings.free_tier_cap,
    }


def _service_role_key_configured() -> bool:
    if settings.supabase_service_role_key.startswith("sb_secret_"):
        return True
    try:
        # Format hint for the server's own configured key only. It cannot
        # authorize a request. User access always goes through verify_token.
        claims = jwt.decode(settings.supabase_service_role_key, options={"verify_signature": False})
    except (jwt.PyJWTError, ValueError, TypeError):
        return False
    return claims.get("role") == "service_role"


def _auth_provider_settings() -> dict:
    try:
        response = httpx.get(
            f"{settings.supabase_url.rstrip('/')}/auth/v1/settings",
            headers={"apikey": settings.supabase_service_role_key},
            timeout=10,
        )
    except httpx.HTTPError:
        return {}
    if response.status_code != 200:
        return {}
    try:
        config = response.json()
    except ValueError:
        return {}
    return config if isinstance(config, dict) and isinstance(config.get("external"), dict) else {}


@app.get("/auth/status")
def auth_status():
    provider_settings = _auth_provider_settings()
    external = provider_settings.get("external", {})
    # Only a positive confirmation of the provider policy enables registration.
    # Existing users can still sign in during a settings outage or signup freeze.
    return {
        "email_signup_ready": (
            external.get("email") is True
            and provider_settings.get("disable_signup") is False
            and provider_settings.get("mailer_autoconfirm") is False
        ),
        "username_password_ready": _service_role_key_configured(),
        "google_enabled": bool(external.get("google")),
        "email_enabled": bool(external.get("email")),
        "signup_disabled": provider_settings.get("disable_signup") is not False,
    }


def _normalize_username(username: str) -> str:
    value = username.strip().lower()
    if len(value) < 3 or len(value) > 24 or any(ch not in USERNAME_CHARS for ch in value):
        raise HTTPException(
            status_code=422,
            detail="Username must be 3-24 characters and use only letters, numbers, or underscores",
        )
    return value


def _username_email(username: str) -> str:
    return f"{username}@users.mirra.local"


def _password_token(email: str, password: str) -> dict:
    try:
        response = httpx.post(
            f"{settings.supabase_url.rstrip('/')}/auth/v1/token?grant_type=password",
            headers={"apikey": settings.supabase_service_role_key},
            json={"email": email, "password": password},
            timeout=15,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Sign-in is temporarily unavailable") from exc
    if response.status_code == 429:
        raise HTTPException(429, "Too many sign-in attempts. Please wait before trying again.")
    if response.status_code >= 500:
        raise HTTPException(503, "Sign-in is temporarily unavailable")
    if response.status_code != 200:
        raise HTTPException(status_code=401, detail="Invalid username or password")
    return response.json()


_SUMMARY_COLUMNS = "id,session_id,user_id,created_at,observation,pattern_to_reduce,thing_to_try_next,stats"


def _fetch_debrief_rows(db: Client, user_id: str, limit: int = 100, offset: int = 0,
                        include_transcript: bool = True) -> list[dict]:
    columns = "*" if include_transcript else _SUMMARY_COLUMNS
    result = (
        db.table("debriefs")
        .select(columns)
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .range(offset, offset + limit - 1)
        .execute()
    )
    return [enrich_debrief_row(row) if include_transcript else {**row, "transcript": None}
            for row in (result.data or [])]


def _summary_rows(db: Client, user_id: str, *, legacy_metrics: bool = False) -> list[dict]:
    # Offline uploads can be saved out of date order. Page through the owner's
    # full history. Only Progress needs old transcripts to derive missing metrics.
    size = 25 if legacy_metrics else 500
    rows = []
    while True:
        page = _fetch_debrief_rows(db, user_id, limit=size, offset=len(rows), include_transcript=legacy_metrics)
        rows.extend({**row, "transcript": None} for row in page)
        if len(page) < size:
            return rows


def _fetch_debrief_row(db: Client, user_id: str, debrief_id: str, *, include_transcript: bool = True) -> dict | None:
    result = (
        db.table("debriefs")
        .select("*" if include_transcript else _SUMMARY_COLUMNS)
        .eq("user_id", user_id)
        .eq("id", debrief_id)
        .maybe_single()
        .execute()
    )
    if not result or not result.data:
        return None
    return enrich_debrief_row(result.data) if include_transcript else {**result.data, "transcript": None}


@app.post("/auth/username/sign-up", status_code=410)
def retired_username_sign_up():
    # Old builds must never create another auto-confirmed account.
    raise HTTPException(410, "Update Mirra to sign up with a verified email address.")


@app.post("/auth/username/sign-in", response_model=UsernameAuthResponse)
def username_sign_in(payload: UsernameAuthRequest, request: Request):
    username = _normalize_username(payload.username)
    check_login_limit(username, request.client.host if request.client else "unknown")
    return _password_token(_username_email(username), payload.password)


@app.get("/usage")
def usage(user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    return get_usage(db, user_id)


@app.get("/profile/summary", response_model=ProfileSummary)
def profile_summary(user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    rows = _summary_rows(db, user_id)
    return build_profile_summary(rows, get_usage(db, user_id))


@app.get("/account/export", response_model=AccountExport)
def account_export(user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    rows = []
    while True:
        page = _fetch_debrief_rows(db, user_id, limit=500, offset=len(rows))
        rows.extend(page)
        if len(page) < 500:
            break
    deleted_ids = []
    while True:
        markers = db.table('debrief_deletions').select('debrief_id').eq('user_id', user_id).order('debrief_id').range(len(deleted_ids), len(deleted_ids) + 499).execute().data or []
        deleted_ids.extend(row['debrief_id'] for row in markers)
        if len(markers) < 500:
            break
    # Receipt metadata can outlive the uploaded file. Preserve that data
    # without telling the owner a finished conversation is still pending.
    uploads = recording_jobs.export(user_id)
    return AccountExport(
        exported_at=datetime.now(timezone.utc),
        user_id=user_id,
        profile=build_profile_summary(rows, get_usage(db, user_id)),
        settings=fetch_user_settings(db, user_id),
        debriefs=rows,
        deleted_conversation_ids=deleted_ids,
        pending_recordings=[job for job in uploads if job['status'] != 'completed'],
        completed_upload_receipts=[job for job in uploads if job['status'] == 'completed'],
    )


@app.delete("/account", status_code=204)
def delete_account(user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    # Auth deletion cascades to debriefs, usage, and settings via their foreign keys.
    with _admission_lock(user_id):
        try:
            db.auth.admin.delete_user(user_id)
        except Exception as exc:
            # A missing project or unavailable endpoint is not evidence that
            # this user's account was deleted. Only replay a confirmed result.
            if not _account_not_found(exc):
                raise
        cancel_recording(user_id)
        recording_jobs.remove_user(user_id)
    return Response(status_code=204)


def _account_not_found(exc: Exception) -> bool:
    return str(getattr(exc, 'status', '')) == '404' and getattr(exc, 'code', None) == 'user_not_found'


def _require_current_account(db: Client, user_id: str, *, queued=False):
    # Signed tokens and durable work can both outlive a deleted user. Do not
    # start new processing, or purge a queued clip on a transport error.
    try:
        account = db.auth.admin.get_user_by_id(user_id)
    except Exception as exc:
        if _account_not_found(exc):
            raise HTTPException(410 if queued else 401, 'This account is no longer available.') from exc
        raise HTTPException(503, 'Could not verify this account. Try again later.') from exc
    if not account.user or account.user.id != user_id:
        raise HTTPException(503 if queued else 401, 'Could not verify this account.')


@app.get("/settings", response_model=UserSettings)
def get_settings(user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    return fetch_user_settings(db, user_id)


@app.patch("/settings", response_model=UserSettings)
def update_settings(
    payload: UserSettingsUpdate,
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    return save_user_settings(db, user_id, payload)


@app.get("/analytics/progress", response_model=ProgressResponse)
def progress_summary(
    weeks: int = Query(8, ge=1, le=26),
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    rows = _summary_rows(db, user_id, legacy_metrics=True)
    return build_progress(rows, max_weeks=weeks)


@app.post("/sessions", response_model=SessionResponse)
def create_session(
    audio: UploadFile = File(...),
    started_at: str | None = Form(None, max_length=100),
    client_duration_seconds: float | None = Form(None, ge=0, le=86400),
    title: str | None = Form(None, max_length=200),
    recording_id: str | None = Form(None, min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$"),
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    # Account-scoped deterministic IDs use the existing primary key for durable duplicate protection.
    debrief_id = str(uuid5(NAMESPACE_URL, f"mirra:{user_id}:{recording_id}")) if recording_id else str(uuid4())
    if debrief_id:
        # ponytail: this suppresses duplicate model work within one process. Across workers the DB
        # primary key still prevents duplicate debriefs; add a DB job lease if scaling workers.
        with _session_lock:
            if debrief_id in _processing_sessions:
                raise HTTPException(status_code=409, detail="This recording is already being processed.")
            _processing_sessions.add(debrief_id)
    try:
        existing = _recording_result(db, user_id, debrief_id)
        if existing:
            return existing
        if not _pipeline_slot.acquire(blocking=False):
            raise HTTPException(status_code=503, detail='Mirra is processing another recording. Your saved recording will upload automatically.', headers={'Retry-After': '60'})
        try:
            with track_recording(user_id, debrief_id) as cancelled:
                return _process_session(audio, started_at, client_duration_seconds, title, user_id, db, debrief_id, cancelled)
        finally:
            _pipeline_slot.release()
    finally:
        if debrief_id:
            with _session_lock:
                _processing_sessions.discard(debrief_id)


def _session_response(db: Client, user_id: str, row: dict):
    usage = get_usage(db, user_id)
    return {"debrief": row, "used_this_month": usage["used_this_month"], "remaining": usage["remaining"]}


def _process_session(audio, started_at, client_duration_seconds, title, user_id, db, debrief_id, cancelled):
    if debrief_id:
        deleted = db.table('debrief_deletions').select('debrief_id').eq('user_id', user_id).eq('debrief_id', debrief_id).maybe_single().execute()
        if deleted and isinstance(deleted.data, dict) and deleted.data.get('debrief_id') == debrief_id:
            raise HTTPException(410, 'This conversation was deleted. Discard its saved audio copy.')
        existing = _fetch_debrief_row(db, user_id, debrief_id)
        if existing:
            return _session_response(db, user_id, existing)
    content_type = (audio.content_type or "").split(";", 1)[0].strip().lower()
    if content_type not in SUPPORTED_AUDIO_TYPES:
        raise HTTPException(status_code=415, detail="Unsupported audio type")

    audio.file.seek(0, 2)
    if audio.file.tell() > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Audio file is too large")
    if audio.file.tell() == 0:
        raise HTTPException(422, "The audio file is empty. Choose a nonempty audio file.")
    audio.file.seek(0)

    if get_usage(db, user_id)['remaining'] <= 0:
        raise HTTPException(402, 'Monthly debrief limit reached')
    _require_current_account(db, user_id)
    user_settings = fetch_user_settings(db, user_id)
    try:
        result = coordinator.run(audio.file, content_type=content_type, coaching_goal=user_settings.coaching_goal,
                                 cancelled=cancelled)
    except (TranscriptionInputTooLarge, coordinator.AudioDurationTooLong) as exc:
        raise HTTPException(413, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, 'Could not decode audio') from exc
    metadata = {
        "started_at": started_at, "client_duration_seconds": client_duration_seconds,
        "original_filename": audio.filename, "content_type": content_type, "title": title,
        "coaching_goal": user_settings.coaching_goal,
    }
    payload = {**result, "session_id": str(uuid4()),
               "transcript": result["transcript"] if fetch_user_settings(db, user_id).save_transcripts else None,
               "stats": {**result["stats"], "metadata": {
                   **result["stats"].get("metadata", {}),
                   **{k: v for k, v in metadata.items() if v is not None},
               }}}
    check_cancelled(cancelled)
    row = complete_recording(db, user_id, debrief_id, payload)
    return _session_response(db, user_id, row)


@app.get("/debriefs", response_model=list[Debrief])
def debriefs(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    include_transcript: bool = Query(True),
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    return _fetch_debrief_rows(db, user_id, limit=limit, offset=offset, include_transcript=include_transcript)


@app.get("/debriefs/{debrief_id}", response_model=Debrief)
def debrief_detail(
    debrief_id: str,
    include_transcript: bool = Query(True),
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    row = _fetch_debrief_row(db, user_id, debrief_id, include_transcript=include_transcript)
    if not row:
        raise HTTPException(status_code=404, detail="Debrief not found")
    return row


@app.delete("/debriefs/{debrief_id}", status_code=204)
def delete_debrief(
    debrief_id: UUID,
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    # Scope the mutation itself: service-role access bypasses database RLS.
    with _admission_lock(user_id):
        db.rpc('delete_debrief_permanently', {'owner_id': user_id, 'target_id': str(debrief_id)}).execute()
        cancel_recording(user_id, str(debrief_id))
        recording_jobs.cancel(user_id, str(debrief_id))
    return Response(status_code=204)


def _recording_result(db, user_id, key):
    deleted = db.table('debrief_deletions').select('debrief_id').eq('user_id', user_id).eq('debrief_id', key).maybe_single().execute()
    if deleted and isinstance(deleted.data, dict) and deleted.data.get('debrief_id') == key:
        raise HTTPException(410, 'This conversation was deleted. Discard its saved audio copy.')
    row = _fetch_debrief_row(db, user_id, key)
    return {"status": "completed", **_session_response(db, user_id, row)} if row else None


@app.post('/recordings')
def start_recording_upload(payload: RecordingUpload, user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    # Serialize the tombstone check and filesystem creation with cancellation.
    # A client may retry a POST while an earlier DELETE is still in flight.
    with _admission_lock(user_id):
        completed = _recording_result(db, user_id, recording_key(user_id, payload.recording_id))
        if completed:
            return completed
        if get_usage(db, user_id)['remaining'] <= 0:
            raise HTTPException(402, 'Monthly debrief limit reached')
        _require_current_account(db, user_id)
        return recording_jobs.create(user_id, payload)


@app.get('/recordings/{recording_id}')
def recording_status(recording_id: str, user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    key = recording_key(user_id, recording_id)
    return _recording_result(db, user_id, key) or recording_jobs.status(user_id, key)


@app.put('/recordings/{recording_id}/audio')
async def upload_recording_chunk(recording_id: str, request: Request, offset: int = Query(ge=0), user_id: str = Depends(verify_token)):
    # Authenticate before reading a bounded body. Byte offsets make lost acknowledgements resumable.
    key = recording_key(user_id, recording_id)
    await run_in_threadpool(recording_jobs.status, user_id, key)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > UPLOAD_CHUNK_BYTES:
            raise HTTPException(413, 'Audio upload chunk is too large')
        data.extend(chunk)
    return await run_in_threadpool(recording_jobs.append, user_id, key, offset, data)


@app.post('/recordings/{recording_id}/complete')
def finish_recording_upload(recording_id: str, user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    key = recording_key(user_id, recording_id)
    return _recording_result(db, user_id, key) or recording_jobs.enqueue(user_id, key)


@app.delete('/recordings/{recording_id}', status_code=204)
def discard_recording(recording_id: str, user_id: str = Depends(verify_token), db: Client = Depends(get_db)):
    key = recording_key(user_id, recording_id)
    with _admission_lock(user_id):
        db.rpc('delete_debrief_permanently', {'owner_id': user_id, 'target_id': key}).execute()
        cancel_recording(user_id, key)
        recording_jobs.cancel(user_id, key)
    return Response(status_code=204)


def _run_recording_job(job, path, progress):
    db = get_db()
    user_id, key = job['user_id'], job['id']
    with _pipeline_slot, track_recording(user_id, key) as cancelled:
        if _recording_result(db, user_id, key):
            return
        _require_current_account(db, user_id, queued=True)
        if get_usage(db, user_id)['remaining'] <= 0:
            raise HTTPException(402, 'Monthly debrief limit reached')
        # Auth tokens can expire while a job runs. Work is bound to its authenticated upload owner.
        user_settings = fetch_user_settings(db, user_id)
        try:
            result = coordinator.run(path, content_type=job['content_type'], coaching_goal=user_settings.coaching_goal,
                                     progress=progress, cancelled=cancelled)
        except (TranscriptionInputTooLarge, coordinator.AudioDurationTooLong) as exc:
            raise HTTPException(413, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, 'Could not decode audio') from exc
        metadata = {k: job[k] for k in ('started_at', 'client_duration_seconds', 'title', 'content_type') if job.get(k) is not None}
        metadata.update(original_filename=job['filename'], coaching_goal=user_settings.coaching_goal)
        save_transcripts = fetch_user_settings(db, user_id).save_transcripts
        progress(100)  # Recheck cancellation before committing.
        payload = {**result, 'session_id': str(uuid4()),
                   'transcript': result['transcript'] if save_transcripts else None,
                   'stats': {**result['stats'], 'metadata': {**result['stats'].get('metadata', {}), **metadata}}}
        check_cancelled(cancelled)
        complete_recording(db, user_id, key, payload)


@app.post("/reflect/week/{week_key}", response_model=ReflectResponse)
def reflect_week(
    week_key: date,
    payload: ReflectRequest,
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    # A distinct endpoint prevents older servers from treating a week as the latest clip.
    if payload.conversation_id or week_key.weekday() != 0:
        raise HTTPException(422, "Choose one week starting on Monday.")
    check_reflect_limit(user_id)
    with track_reflection(user_id) as cancelled:
        _require_current_account(db, user_id)
        rows = _summary_rows(db, user_id)
        weeks = build_progress(rows, max_weeks=26).weeks
        week = next((item for item in weeks if item.week_key == week_key.isoformat()), None)
        if week is None or not week.conversation_count:
            raise HTTPException(404, "No saved conversations for that week. Refresh Progress and try again.")

        set_reflection_context(cancelled, (str(item.id) for item in week.conversations))
        preferences = fetch_user_settings(db, user_id)
        check_cancelled(cancelled)
        text = generate_reflection(
            [], payload, week=week, coaching_tone=preferences.coaching_tone,
            coaching_depth=preferences.coaching_depth, coaching_goal=preferences.coaching_goal,
            cancelled=cancelled,
        )
        check_cancelled(cancelled)
        if not text:
            raise HTTPException(503, "Weekly coaching is unavailable right now. Your message is here to retry.")
        return {"reply": text, "used_model": True}


@app.post("/reflect", response_model=ReflectResponse)
def reflect(
    payload: ReflectRequest,
    user_id: str = Depends(verify_token),
    db: Client = Depends(get_db),
):
    check_reflect_limit(user_id)
    target = str(payload.conversation_id) if payload.conversation_id else None
    with track_reflection(user_id, target) as cancelled:
        _require_current_account(db, user_id)
        preferences = fetch_user_settings(db, user_id)
        include = preferences.include_transcript_in_reflect
        if target:
            row = _fetch_debrief_row(db, user_id, target, include_transcript=include)
            if not row:
                raise HTTPException(status_code=404, detail="Debrief not found")
            rows = [row]
        else:
            rows = _fetch_debrief_rows(db, user_id, limit=1, include_transcript=include)

        set_reflection_context(cancelled, (str(item['id']) for item in rows))
        text = generate_reflection(
            rows, payload, coaching_tone=preferences.coaching_tone,
            coaching_depth=preferences.coaching_depth, include_transcript=include,
            coaching_goal=preferences.coaching_goal, cancelled=cancelled,
        )
        check_cancelled(cancelled)
        if text:
            return {"reply": text, "used_model": True}

        return {"reply": fallback_reflection(rows, payload.prompt), "used_model": False}
