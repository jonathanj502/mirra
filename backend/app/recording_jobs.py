"""Resumable, account-scoped uploads and a single durable local processing queue."""
import json
import logging
import math
import os
from pathlib import Path
import shutil
from tempfile import TemporaryFile
from threading import Condition, Event, RLock, Thread
import time
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import HTTPException
from pydantic import BaseModel, Field

MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024
MAX_STORED_AUDIO_BYTES = 8 * MAX_AUDIO_BYTES
MAX_PENDING_JOBS = 1024
MAX_ACTIVE_PER_ACCOUNT = 4
MAX_RETAINED_PER_ACCOUNT = 6
UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024
RETENTION_SECONDS = 24 * 60 * 60
EMPTY_UPLOAD_RETENTION_SECONDS = 15 * 60
STORAGE_RESERVE_BYTES = 64 * 1024 * 1024
SUPPORTED_AUDIO_TYPES = {"audio/aac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav",
                         "audio/x-m4a", "audio/x-wav", "audio/webm"}
logger = logging.getLogger(__name__)


class RecordingUpload(BaseModel):
    recording_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    total_bytes: int = Field(gt=0, le=MAX_AUDIO_BYTES)
    content_type: str = Field(max_length=100)
    retry_failed: bool | None = None
    filename: str = Field(default="recording.m4a", max_length=200)
    title: str | None = Field(default=None, max_length=200)
    started_at: str | None = Field(default=None, max_length=100)
    client_duration_seconds: float | None = Field(default=None, ge=0, le=86400)


def recording_key(user_id: str, recording_id: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"mirra:{user_id}:{recording_id}"))


def _is_owner_marker(name):
    try:
        return name.startswith("owner-") and name == f"owner-{UUID(name[6:])}"
    except ValueError:
        return False


class RecordingJobs:
    # ponytail: one process and one persistent volume. Use shared object storage and a DB lease
    # before running multiple workers/replicas; never point multiple processes at this directory.
    def __init__(self, directory):
        self.root = Path(directory)
        self.lock = RLock()
        self.changed = Condition(self.lock)
        self.stop_event = Event()
        self.thread = None
        self.active = None
        self.damaged = False
        self.cleanup_pending = False

    def available(self):
        # A liveness response alone does not mean audio can be accepted.
        # Mount durability and backup exclusion require separate verification.
        return bool(self.thread and self.thread.is_alive() and not self.stop_event.is_set()
                    and not self.damaged and not self.cleanup_pending
                    and shutil.disk_usage(self.root).free > STORAGE_RESERVE_BYTES)

    def _path(self, key):
        # Keys are generated here, never supplied as a filesystem path by a caller.
        return self.root / str(UUID(key))

    def _owner_marker(self, key, user_id):
        # A zero-byte, job-specific tag lets account deletion find audio even
        # if the mutable manifest was damaged during a crash. It never grants
        # permission to read, upload or process anything.
        tag = uuid5(NAMESPACE_URL, f"mirra:cleanup:{key}:{user_id}")
        return self._path(key) / f"owner-{tag}"

    def _read(self, key, user_id=None):
        try:
            folder = self._path(key)
            state = folder / "state.json"
            if folder.is_symlink() or state.is_symlink() or (folder / "audio").is_symlink():
                raise ValueError("Unexpected link in recording storage")
            if (folder / "discard").exists():
                raise HTTPException(404, "Recording upload not found.")
            job = json.loads(state.read_text(encoding="utf-8"))
            # A corrupted manifest must neither redirect work to another
            # owner's folder nor stop unrelated uploads and deletions.
            if (job["id"] != key or not isinstance(job["user_id"], str)
                    or recording_key(job["user_id"], job["recording_id"]) != key
                    or job["status"] not in ("uploading", "queued", "processing", "failed", "completed", "cancelled")
                    or not all(math.isfinite(job[field]) for field in ("updated_at", "retry_at"))
                    or not isinstance(job["attempts"], int) or not isinstance(job["total_bytes"], int)
                    or job["content_type"] not in SUPPORTED_AUDIO_TYPES):
                raise ValueError("Inconsistent recording state")
        except FileNotFoundError:
            raise HTTPException(404, "Recording upload not found. Resume from the saved audio on your device.")
        except (KeyError, TypeError, ValueError, OverflowError, OSError) as exc:
            raise HTTPException(503, "Recording storage is unavailable. Keep the original on your device.") from exc
        if user_id is not None and job["user_id"] != user_id:
            raise HTTPException(404, "Recording upload not found.")
        return job

    def _write(self, job):
        folder = self._path(job["id"])
        folder.mkdir(parents=True, exist_ok=True)
        temporary = folder / "state.tmp"
        with temporary.open("w", encoding="utf-8") as target:
            json.dump(job, target)
            target.flush()
            os.fsync(target.fileno())
        temporary.replace(folder / "state.json")

    def _all(self, orphans=None, unreadable=None):
        if not self.root.exists():
            return []
        jobs = []
        damaged = False
        for folder in self.root.iterdir():
            try:
                key = UUID(folder.name)
            except ValueError:
                continue
            if key.version != 5 or str(key) != folder.name or folder.is_symlink() or not folder.is_dir():
                continue
            try:
                jobs.append(self._read(folder.name))
            except HTTPException as exc:
                if unreadable is not None:
                    unreadable.append(folder)
                if exc.status_code == 404 and orphans is not None:
                    orphans.append(folder)
                elif exc.status_code != 404:
                    damaged = True
        if damaged and not self.damaged:
            logger.error("Unreadable recording state. Inspect the private recording volume.")
        self.damaged = damaged
        return jobs

    @staticmethod
    def _clear_scratch(folder):
        for directory in folder.glob("analysis-*"):
            if not directory.is_symlink() and directory.is_dir():
                shutil.rmtree(directory)

    @classmethod
    def _erase(cls, folder):
        # Remove all audio before the manifest. An interrupted recursive delete
        # must not leave a recording invisible to expiry and cancellation.
        cls._clear_scratch(folder)
        (folder / "audio").unlink(missing_ok=True)
        shutil.rmtree(folder)

    def _prune(self):
        jobs = []
        next_wake = None
        now = time.time()
        orphans = []
        cleanup_pending = False
        for job in self._all(orphans):
            due = None
            if job["status"] == "queued":
                due = job["retry_at"]
            elif job["status"] != "processing" and job["id"] != self.active:
                folder = self._path(job["id"])
                audio = folder / "audio"
                empty = job["status"] == "uploading" and (not audio.exists() or audio.stat().st_size == 0)
                due = job["updated_at"] + (EMPTY_UPLOAD_RETENTION_SECONDS if empty else RETENTION_SECONDS)
                if job["status"] == "cancelled" or now >= due:
                    try:
                        self._erase(folder)
                        continue
                    except OSError:
                        cleanup_pending = True
                        due = now + 60
            if due is not None and (next_wake is None or due < next_wake):
                next_wake = due
            jobs.append(job)
        # Earlier versions could lose state.json before removing audio.
        # Clear temporary analysis scratch, then expire only known spool files
        # in canonical job directories. Preserve unrecognized files.
        for folder in orphans:
            if folder.name == self.active:
                continue
            try:
                if (folder / "discard").is_file():
                    self._erase(folder)
                    continue
                modified = folder.stat().st_mtime
                self._clear_scratch(folder)
                parts = list(folder.iterdir())
                if any((p.name not in ('audio', 'state.tmp') and not _is_owner_marker(p.name))
                       or p.is_symlink() or not p.is_file() for p in parts):
                    continue
                due = max([modified, *(p.stat().st_mtime for p in parts)]) + RETENTION_SECONDS
                if now >= due:
                    for part in parts:
                        part.unlink()
                    folder.rmdir()
                    continue
            except OSError:
                cleanup_pending = True
                due = now + 60
            if next_wake is None or due < next_wake:
                next_wake = due
        if cleanup_pending and not self.cleanup_pending:
            logger.warning("Recording expiry could not finish. Retrying later.")
        self.cleanup_pending = cleanup_pending
        return jobs, next_wake

    def status(self, user_id, key):
        with self.lock:
            job = self._read(key, user_id)
            path = self._path(key) / "audio"
            return {**job, "uploaded_bytes": path.stat().st_size if path.exists() else 0,
                    "chunk_bytes": UPLOAD_CHUNK_BYTES}

    def create(self, user_id, payload: RecordingUpload):
        if payload.content_type not in SUPPORTED_AUDIO_TYPES:
            raise HTTPException(415, "Unsupported audio type")
        key = recording_key(user_id, payload.recording_id)
        with self.lock:
            jobs, _ = self._prune()
            pending = [j for j in jobs if j["status"] not in ("completed", "cancelled")]
            owned = [j for j in pending if j["user_id"] == user_id]
            active = sum(j["status"] != "failed" for j in owned)
            folder = self._path(key)
            if (folder / "state.json").exists():
                job = self._read(key, user_id)
                if any(job[k] != payload.model_dump()[k] for k in ("total_bytes", "content_type")):
                    raise HTTPException(409, "This recording ID belongs to a different audio file.")
                if job["status"] == "cancelled":
                    raise HTTPException(410, "This recording was discarded.")
                transient = job["status"] == "failed" and job.get("error_status", 0) >= 500
                legacy = transient and payload.retry_failed is None
                if legacy and job.get("legacy_retry_used"):
                    # Old builds lack a manual retry switch. End their automatic
                    # retry loop with the existing keep-on-device response.
                    return {**self.status(user_id, key), "error_status": 422,
                            "error": "Could not process this recording. The saved audio is still on your device."}
                if job["status"] == "failed" and (job.get("error_status") == 402 or
                        transient and (payload.retry_failed or legacy) and job["retry_at"] <= time.time()):
                    if active >= MAX_ACTIVE_PER_ACCOUNT:
                        raise HTTPException(503, "The recording queue is busy. Your device will retry later.")
                    if legacy:
                        job["legacy_retry_used"] = True
                    # Admission has rechecked quota. A prior 402 must not
                    # leave the manual retry cooldown on a newly admitted job.
                    job.update(status="uploading", attempts=0, progress=0, retry_at=0, updated_at=time.time())
                    job.pop("error_status", None)
                    job.pop("error", None)
                    self._write(job)
                return self.status(user_id, key)
            if folder.exists() or folder.is_symlink():
                raise HTTPException(503, "Could not verify the saved upload. Keep your original on this device.")
            # A few bad clips must not block every upload. Bound failed and active
            # files together so a single account can never exhaust the global budget.
            if len(owned) >= MAX_RETAINED_PER_ACCOUNT:
                raise HTTPException(503, "Discard unsuccessful recordings to make room for new uploads.")
            if active >= MAX_ACTIVE_PER_ACCOUNT or len(pending) >= MAX_PENDING_JOBS:
                raise HTTPException(503, "The recording queue is full. Your device will resume uploading later.")
            job = {**payload.model_dump(exclude={"retry_failed"}), "id": key, "user_id": user_id, "status": "uploading",
                   "progress": 0, "attempts": 0, "updated_at": time.time(), "retry_at": 0}
            self._write(job)
            self._owner_marker(key, user_id).touch()
            self.changed.notify()  # Schedule expiry even if no audio arrives.
            return self.status(user_id, key)

    def append(self, user_id, key, offset, data):
        with self.lock:
            job = self._read(key, user_id)
            if job["status"] != "uploading":
                raise HTTPException(409, "This recording is no longer accepting audio.")
            path = self._path(key) / "audio"
            size = path.stat().st_size if path.exists() else 0
            if offset != size:
                raise HTTPException(409, "Upload position changed. Resume from the saved position.")
            if not data or len(data) > UPLOAD_CHUNK_BYTES or size + len(data) > job["total_bytes"]:
                raise HTTPException(413, "Invalid audio upload chunk.")
            # Charge received bytes, never a client's declared file size. The lock makes this
            # check atomic across uploads, including cancelled audio still in use by a decoder.
            stored_bytes = sum(audio.stat().st_size for audio in self.root.glob("*/audio"))
            if stored_bytes + len(data) > MAX_STORED_AUDIO_BYTES:
                raise HTTPException(503, "Recording storage is temporarily full. Your device will resume uploading later.")
            if shutil.disk_usage(self.root).free < len(data) + STORAGE_RESERVE_BYTES:
                raise HTTPException(507, "Recording storage is temporarily full. Your audio remains on your device.")
            if size == 0 and not self._owner_marker(key, user_id).exists():
                self._owner_marker(key, user_id).touch()
            with path.open("ab") as target:
                try:
                    target.write(data)
                    target.flush()
                    os.fsync(target.fileno())
                except OSError:
                    target.truncate(size)
                    raise
            job["updated_at"] = time.time()
            self._write(job)
            return self.status(user_id, key)

    def enqueue(self, user_id, key):
        with self.lock:
            job = self.status(user_id, key)
            if job["status"] in ("queued", "processing", "completed"):
                return job
            if job["status"] == "cancelled":
                raise HTTPException(410, "This recording was discarded.")
            if job["uploaded_bytes"] != job["total_bytes"]:
                raise HTTPException(409, "The recording upload is not complete.")
            # Permanent media errors need a different source file, not automatic repeated AI calls.
            if job["status"] == "failed":
                raise HTTPException(job["error_status"], job["error"])
            job.update(status="queued", updated_at=time.time())
            self._write(job)
            self.changed.notify()
            return job

    def cancel(self, user_id, key):
        with self.lock:
            try:
                job = self._read(key, user_id)
            except HTTPException as exc:
                folder = self._path(key)
                if not folder.is_symlink() and self._owner_marker(key, user_id).is_file():
                    (folder / 'discard').touch()
                    self.changed.notify()
                    if self.active != key:
                        self._erase(folder)
                    return
                if exc.status_code == 404:
                    return
                raise
            job.update(status="cancelled", updated_at=time.time())
            self._write(job)
            if self.active != key:
                try:
                    self._erase(self._path(key))
                finally:
                    self.changed.notify()

    def remove_user(self, user_id):
        with self.lock:
            unreadable = []
            for job in self._all(unreadable=unreadable):
                if job["user_id"] == user_id:
                    self.cancel(user_id, job["id"])
            for folder in unreadable:
                if self._owner_marker(folder.name, user_id).is_file():
                    self.cancel(user_id, folder.name)

    def export(self, user_id):
        with self.lock:
            return [j for j in self._all() if j["user_id"] == user_id and j["status"] != "cancelled"]

    def process_one(self, process, *, wait=False):
        with self.changed:
            # Admission and waiting share the lock. An enqueue cannot race
            # between checking the queue and falling asleep. An empty queue
            # has no timer, and partial uploads only need their expiry wake.
            while True:
                if wait and self.stop_event.is_set():
                    return False
                jobs, next_wake = self._prune()
                now = time.time()
                ready = (j for j in jobs if j["status"] == "queued" and j["retry_at"] <= now)
                job = min(ready, key=lambda j: j["updated_at"], default=None)
                if job:
                    break
                if not wait:
                    return False
                self.changed.wait(None if next_wake is None else max(0, next_wake - now))
            job.update(status="processing", attempts=job["attempts"] + 1, updated_at=time.time())
            self._write(job)
            self.active = job["id"]

        def progress(value):
            with self.lock:
                current = self._read(job["id"])
                if current["status"] == "cancelled":
                    raise HTTPException(410, "This recording was discarded.")
                current.update(progress=value, updated_at=time.time())
                self._write(current)

        try:
            process(job, self._path(job["id"]) / "audio", progress)
            with self.lock:
                current = self._read(job["id"])
                if current["status"] != "cancelled":
                    current.update(status="completed", progress=100, updated_at=time.time())
                    self._write(current)
                (self._path(job["id"]) / "audio").unlink(missing_ok=True)
        except Exception as exc:
            with self.lock:
                current = self._read(job["id"])
                if current["status"] != "cancelled":
                    code = exc.status_code if isinstance(exc, HTTPException) else 503
                    if code == 410:
                        # A confirmed deletion can outlive an interrupted
                        # cleanup. Persist cancellation before removing files.
                        current.update(status="cancelled", updated_at=time.time())
                        self._write(current)
                        return True
                    retry = code >= 500 and current["attempts"] < 3
                    current.update(status="queued" if retry else "failed", error_status=code,
                                   error=str(exc.detail) if isinstance(exc, HTTPException) else
                                   "Could not finish processing. Your original recording is still saved on your device.",
                                   retry_at=time.time() + (60 * current["attempts"] if retry else 15 * 60),
                                   updated_at=time.time())
                    self._write(current)
                    logger.warning("Recording processing failed (%s)", type(exc).__name__)
        finally:
            with self.lock:
                try:
                    folder = self._path(job["id"])
                    if (folder / "discard").exists() or self._read(job["id"])["status"] == "cancelled":
                        self._erase(folder)
                finally:
                    self.active = None
        return True

    def start(self, process):
        with self.lock:
            if self.thread and self.thread.is_alive():
                if self.stop_event.is_set():
                    raise RuntimeError("The previous recording worker is still stopping.")
                return
            self.root.mkdir(parents=True, exist_ok=True)
            # Prove write access as the actual (non-root) runtime user. A
            # mounted volume can hide the permissions from the container build.
            with TemporaryFile(dir=self.root) as probe:
                probe.write(b'1')
                probe.flush()
                os.fsync(probe.fileno())
            for job in self._all():
                marker = self._owner_marker(job["id"], job["user_id"])
                if not marker.exists():
                    marker.touch()
                self._clear_scratch(self._path(job["id"]))
                if job["status"] == "processing":
                    # The process may have died before the exception handler
                    # ran. Do not restart the same crashing decoder forever.
                    if job["attempts"] >= 3:
                        job.update(status="failed", error_status=422, updated_at=time.time(),
                                   error="Processing repeatedly stopped. Keep the original and try a smaller file.")
                    else:
                        delay = 60 * job["attempts"] if job["attempts"] > 1 else 0
                        job.update(status="queued", retry_at=time.time() + delay)
                    self._write(job)
                if job["status"] == "completed":
                    (self._path(job["id"]) / "audio").unlink(missing_ok=True)
            self.stop_event.clear()
            self.thread = Thread(target=self._work, args=(process,), name="mirra-recordings", daemon=True)
            self.thread.start()

    def _work(self, process):
        while not self.stop_event.is_set():
            try:
                self.process_one(process, wait=True)
            except Exception as exc:
                logger.error("Recording worker failed (%s)", type(exc).__name__)
                self.stop_event.wait(5)

    def stop(self):
        with self.changed:
            self.stop_event.set()
            self.changed.notify_all()
            previous = self.thread
        if previous:
            previous.join(timeout=2)
