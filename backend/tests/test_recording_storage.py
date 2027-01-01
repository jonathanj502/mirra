import os
import time
from threading import Event
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

import app.main as main
from app.recording_jobs import RecordingJobs, RecordingUpload, RETENTION_SECONDS


def upload(name):
    return RecordingUpload(recording_id=name, total_bytes=3, content_type='audio/mp4')


def test_invalid_or_misdirected_manifest_cannot_block_or_redirect_other_work(tmp_path):
    jobs = RecordingJobs(tmp_path)
    first = jobs.create('first', upload('broken'))
    path = jobs._path(first['id']) / 'state.json'
    path.write_text('{truncated', encoding='utf8')
    unrelated = tmp_path / 'not-a-job'
    unrelated.mkdir()
    (unrelated / 'state.json').write_text('{}')
    second = jobs.create('second', upload('healthy'))
    assert jobs.damaged
    assert jobs.export('first') == []
    with pytest.raises(HTTPException) as error:
        jobs.create('first', upload('broken'))
    assert error.value.status_code == 503
    jobs.append('second', second['id'], 0, b'abc')
    jobs.enqueue('second', second['id'])
    path.write_bytes((jobs._path(second['id']) / 'state.json').read_bytes())
    seen = []
    assert jobs.process_one(lambda row, audio, _: seen.append((row['user_id'], audio.read_bytes())))
    assert seen == [('second', b'abc')]
    assert not jobs.process_one(lambda *_: pytest.fail('Misdirected manifest was processed'))
    assert path.exists() and (unrelated / 'state.json').exists()


def test_an_interrupted_cleanup_never_reuses_or_leaves_orphaned_audio(tmp_path):
    jobs = RecordingJobs(tmp_path)
    payload = upload('lost-state')
    key = jobs.create('owner', payload)['id']
    folder = jobs._path(key)
    jobs.append('owner', key, 0, b'abc')
    (folder / 'state.json').unlink()
    scratch = folder / 'analysis-abandoned'
    scratch.mkdir()
    (scratch / 'decoded.pcm').write_bytes(b'pcm')
    with pytest.raises(HTTPException) as error:
        jobs.create('owner', payload)
    assert error.value.status_code == 503
    assert not scratch.exists()
    assert (folder / 'audio').read_bytes() == b'abc'
    before_expiry = time.time() - RETENTION_SECONDS - 1
    for path in (*folder.iterdir(), folder):
        os.utime(path, (before_expiry, before_expiry))
    assert not jobs.process_one(lambda *_: pytest.fail('Unowned audio was processed'))
    assert not folder.exists()
    assert jobs.create('owner', payload)['uploaded_bytes'] == 0


@pytest.mark.parametrize('missing', [True, False])
def test_account_removal_finds_its_own_damaged_uploads_without_loading_or_deleting_other_audio(tmp_path, missing):
    jobs = RecordingJobs(tmp_path)
    owners = ['first', 'second']
    keys = [jobs.create(owner, upload('same'))['id'] for owner in owners]
    for owner, key in zip(owners, keys):
        jobs.append(owner, key, 0, b'abc')
        state = jobs._path(key) / 'state.json'
        if missing:
            state.unlink()
        else:
            state.write_text('broken')
    restored = RecordingJobs(tmp_path)
    restored.remove_user('first')
    assert not restored._path(keys[0]).exists()
    assert (restored._path(keys[1]) / 'audio').read_bytes() == b'abc'
    assert restored.export('first') == []
    restored.remove_user('second')
    assert not list(tmp_path.iterdir())


def test_readable_jobs_from_an_earlier_build_acquire_deletion_markers(tmp_path):
    jobs = RecordingJobs(tmp_path)
    key = jobs.create('owner', upload('previous'))['id']
    jobs.append('owner', key, 0, b'abc')
    marker = jobs._owner_marker(key, 'owner')
    marker.unlink()
    restored = RecordingJobs(tmp_path)
    restored.start(lambda *_: None)
    try:
        assert marker.is_file() and not marker.read_bytes()
        (restored._path(key) / 'state.json').write_text('corrupt')
        restored.remove_user('owner')
        assert not restored._path(key).exists()
    finally:
        restored.stop()


def test_expiry_io_failure_is_retried_without_blocking_another_job(tmp_path):
    jobs = RecordingJobs(tmp_path)
    stale = jobs.create('first', upload('expired'))
    healthy = jobs.create('second', upload('normal'))
    jobs.append('second', healthy['id'], 0, b'abc')
    jobs.enqueue('second', healthy['id'])
    stale['updated_at'] -= RETENTION_SECONDS + 1
    jobs._write(stale)
    with patch.object(jobs, '_erase', side_effect=PermissionError()):
        assert jobs.process_one(lambda *_: None)
        assert jobs.cleanup_pending
    assert not jobs.process_one(lambda *_: None)
    assert not jobs.cleanup_pending
    assert jobs.status('second', healthy['id'])['status'] == 'completed'
    assert not jobs._path(stale['id']).exists()


def test_production_readiness_requires_a_working_spool_and_running_worker(tmp_path, monkeypatch):
    jobs = RecordingJobs(tmp_path)
    monkeypatch.setattr(main, 'recording_jobs', jobs)
    monkeypatch.setattr(main.settings, 'environment', 'production')
    monkeypatch.setattr(main.settings, 'openai_api_key', 'fixture')
    assert main.ready(MagicMock()).status_code == 503
    with patch('app.recording_jobs.TemporaryFile', side_effect=PermissionError()):
        with pytest.raises(PermissionError):
            jobs.start(lambda *_: None)
    assert jobs.thread is None
    jobs.start(lambda *_: None)
    try:
        assert main.ready(MagicMock())['status'] == 'ready'
        with patch('app.recording_jobs.shutil.disk_usage', return_value=MagicMock(free=0)):
            assert main.ready(MagicMock()).status_code == 503
        assert not list(tmp_path.iterdir())
    finally:
        jobs.stop()
    assert not jobs.available()


def test_start_while_a_worker_is_stopping_cannot_silently_lose_the_next_worker(tmp_path):
    jobs = RecordingJobs(tmp_path)
    key = jobs.create('owner', upload('finishing'))['id']
    jobs.append('owner', key, 0, b'abc')
    jobs.enqueue('owner', key)
    entered, release = Event(), Event()

    def process(*_):
        entered.set()
        release.wait(10)

    jobs.start(process)
    try:
        assert entered.wait(5)
        jobs.stop_event.set()
        with pytest.raises(RuntimeError, match='still stopping'):
            jobs.start(process)
    finally:
        release.set()
        jobs.stop()
    jobs.start(process)
    try:
        assert jobs.available()
    finally:
        jobs.stop()
