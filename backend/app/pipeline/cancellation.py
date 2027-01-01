"""Stop new provider sends when a conversation or account is removed."""
from collections.abc import Iterable
from contextlib import contextmanager
from dataclasses import dataclass, field
from threading import Event, Lock

from fastapi import HTTPException
from openai import DefaultHttpxClient, OpenAIError


class RecordingCancelled(OpenAIError):
    """The SDK propagates OpenAIError without retrying a cancelled send."""


@dataclass
class _Context:
    owner: str
    keys: frozenset[str] | None
    # Keep IDs only while discovering the latest conversation or a week.
    # An unrelated discard in that interval must not interrupt a chat.
    removed: set[str] = field(default_factory=set)


_lock = Lock()
# A conversation can have several simultaneous chats or a processing job.
_active: dict[Event, _Context] = {}


@contextmanager
def _track(owner: str, keys: frozenset[str] | None, detail: str):
    flag = Event()
    with _lock:
        _active[flag] = _Context(owner, keys)
    try:
        yield flag
    except OpenAIError as exc:
        # Preserve unrelated provider failures. A discarded request can also
        # finish in a transport error if a connection was already in flight.
        if not flag.is_set():
            raise
        raise HTTPException(410, detail) from exc
    finally:
        with _lock:
            del _active[flag]


def track_recording(owner: str, key: str):
    return _track(owner, frozenset([key]), 'This recording was discarded.')


def track_reflection(owner: str, key: str | None = None):
    # Start tracking before reading context, including the implicit latest
    # conversation. A deletion during those reads cannot be missed.
    keys = frozenset([key]) if key is not None else None
    return _track(owner, keys, 'This coaching context was removed. Return to your conversations.')


def set_reflection_context(flag: Event, keys: Iterable[str]):
    selected = frozenset(keys)
    with _lock:
        context = _active[flag]
        context.keys = selected
        if not context.removed.isdisjoint(selected):
            flag.set()
        context.removed.clear()
    check_cancelled(flag)


def cancel_recording(owner: str, key: str | None = None):
    with _lock:
        for flag, context in _active.items():
            if context.owner != owner:
                continue
            if key is None:
                flag.set()
            elif context.keys is None:
                context.removed.add(key)
            elif key in context.keys:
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
