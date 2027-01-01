"""Stop future provider requests for a recording that has been deleted."""
from contextlib import contextmanager
from threading import Event, Lock

from fastapi import HTTPException
from openai import DefaultHttpxClient, OpenAIError


class RecordingCancelled(OpenAIError):
    """The SDK propagates OpenAIError without retrying a cancelled send."""


_lock = Lock()
_active: dict[tuple[str, str], Event] = {}


@contextmanager
def track_recording(owner: str, key: str):
    # Both processing paths hold the single pipeline slot. Register before
    # the final owner and tombstone checks, and release on every error.
    flag = Event()
    with _lock:
        _active[owner, key] = flag
    try:
        yield flag
    except OpenAIError as exc:
        # Preserve unrelated provider failures. A discarded request can also
        # finish in a transport error if a connection was already in flight.
        if not flag.is_set():
            raise
        raise HTTPException(410, 'This recording was discarded.') from exc
    finally:
        with _lock:
            del _active[owner, key]


def cancel_recording(owner: str, key: str | None = None):
    with _lock:
        for (user_id, recording_id), flag in _active.items():
            if user_id == owner and (key is None or recording_id == key):
                flag.set()


def check_cancelled(flag: Event | None):
    if flag is not None and flag.is_set():
        raise RecordingCancelled('This recording was discarded.')


def request_options(flag: Event | None):
    if flag is None:
        return {}

    # Check each actual send, including SDK retries and the individual
    # summaries of a long conversation. In-flight requests may still finish.
    def before_send(_request):
        check_cancelled(flag)

    return {'http_client': DefaultHttpxClient(event_hooks={'request': [before_send]})}
