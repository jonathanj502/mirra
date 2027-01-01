from unittest.mock import MagicMock, patch
from uuid import UUID

import httpx
import numpy as np
import pytest
from fastapi import HTTPException
from openai import OpenAIError

import app.main as main
from app.pipeline import cancellation, coaching, transcription
from app.recording_jobs import RecordingJobs, RecordingUpload, recording_key


@pytest.mark.parametrize('target', ['account', 'conversation', 'discard'])
def test_deletion_endpoints_stop_only_the_owners_inflight_recording(target):
    db = MagicMock()
    key = recording_key('owner', 'first')
    with patch.object(main, 'recording_jobs'):
        with pytest.raises(HTTPException) as gone:
            with cancellation.track_recording('owner', key) as stopped:
                main.delete_account('other', db)
                main.discard_recording('second', 'owner', db)
                cancellation.check_cancelled(stopped)
                if target == 'account':
                    main.delete_account('owner', db)
                elif target == 'conversation':
                    main.delete_debrief(UUID(key), 'owner', db)
                else:
                    main.discard_recording('first', 'owner', db)
                cancellation.check_cancelled(stopped)
    assert gone.value.status_code == 410
    assert not cancellation._active


@pytest.mark.parametrize('phase', ['transcription', 'coaching', 'long_summary'])
def test_no_additional_provider_request_after_discard(monkeypatch, phase):
    # The real SDK may retry a 503, or need multiple summaries. Only the
    # original request can enter the mock transport once deletion succeeds.
    calls = []

    def first(request):
        calls.append(request.url.path)
        cancellation.cancel_recording('owner', 'clip')
        if phase == 'long_summary':
            return httpx.Response(200, json={
                'id': 'resp_sample', 'object': 'response', 'created_at': 1, 'model': 'gpt-4.1',
                'status': 'completed', 'parallel_tool_calls': True, 'tool_choice': 'auto', 'tools': [],
                'output': [{'id': 'msg_sample', 'type': 'message', 'role': 'assistant', 'status': 'completed',
                            'content': [{'type': 'output_text', 'text': '{"notes":"Example"}', 'annotations': []}]}],
            })
        return httpx.Response(503, headers={'Retry-After': '0.01'}, json={'error': {'message': 'Retry'}})

    def offline_client(**kwargs):
        return httpx.Client(transport=httpx.MockTransport(first), **kwargs)

    monkeypatch.setattr(cancellation, 'DefaultHttpxClient', offline_client)
    monkeypatch.setattr(coaching.settings, 'openai_api_key', 'fixture')
    with pytest.raises(HTTPException) as gone:
        with cancellation.track_recording('owner', 'clip') as stopped:
            if phase == 'transcription':
                transcription.transcribe(np.zeros(160, dtype=np.float32), 16000, cancelled=stopped)
            else:
                text = 'Example conversation. ' * (4000 if phase == 'long_summary' else 1)
                coaching.analyze(text, {}, cancelled=stopped)
    assert gone.value.status_code == 410
    assert len(calls) == 1
    assert not cancellation._active


def test_inflight_failure_after_discard_does_not_restart_a_queued_job(tmp_path, monkeypatch):
    db = MagicMock()
    db.auth.admin.get_user_by_id.return_value.user.id = 'owner'
    jobs = RecordingJobs(tmp_path)
    key = jobs.create('owner', RecordingUpload(recording_id='clip', total_bytes=3, content_type='audio/mp4'))['id']
    jobs.append('owner', key, 0, b'abc')
    jobs.enqueue('owner', key)
    monkeypatch.setattr(main, 'recording_jobs', jobs)
    monkeypatch.setattr(main, 'get_db', lambda: db)
    monkeypatch.setattr(main, '_recording_result', lambda *_: None)
    monkeypatch.setattr(main, 'get_usage', lambda *_: {'remaining': 1})
    monkeypatch.setattr(main, 'fetch_user_settings', MagicMock())

    def process(_, **kwargs):
        main.discard_recording('clip', 'owner', db)
        assert kwargs['cancelled'].is_set()
        raise OpenAIError('connection interrupted')

    monkeypatch.setattr(main.coordinator, 'run', process)
    with patch.object(main, 'complete_recording') as commit:
        assert jobs.process_one(main._run_recording_job)
        assert not jobs.process_one(main._run_recording_job)
        commit.assert_not_called()
    assert not jobs._path(key).exists()
    assert not cancellation._active


def test_uncancelled_provider_failure_is_not_treated_as_deletion():
    with pytest.raises(OpenAIError):
        with cancellation.track_recording('owner', 'clip'):
            raise OpenAIError('connection interrupted')
    assert not cancellation._active
