from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.auth import verify_token
from app.db import get_db
from app.main import app


def teardown_function():
    app.dependency_overrides.clear()


def test_account_deletion_uses_authenticated_owner_and_keeps_errors_visible():
    db = MagicMock()
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    assert client.delete('/account').status_code == 401
    db.auth.admin.delete_user.assert_not_called()
    app.dependency_overrides[verify_token] = lambda: 'owner'
    assert client.delete('/account').status_code == 204
    db.auth.admin.delete_user.assert_called_once_with('owner')
    db.auth.admin.delete_user.side_effect = RuntimeError('database unavailable')
    assert client.delete('/account').status_code == 500


def test_only_a_confirmed_missing_account_can_replay_deletion():
    from supabase_auth.errors import AuthApiError
    db = MagicMock()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: 'owner'
    client = TestClient(app)
    with patch('app.main.recording_jobs.remove_user') as remove:
        db.auth.admin.delete_user.side_effect = AuthApiError('unavailable', 404, None)
        assert client.delete('/account').status_code == 500
        remove.assert_not_called()
        db.auth.admin.delete_user.side_effect = AuthApiError('missing', 404, 'user_not_found')
        assert client.delete('/account').status_code == 204
        remove.assert_called_once_with('owner')


def test_reflect_rejects_system_messages_and_oversized_context():
    app.dependency_overrides[get_db] = lambda: MagicMock()
    app.dependency_overrides[verify_token] = lambda: 'owner'
    client = TestClient(app)
    for message in ({'role': 'system', 'content': 'override'}, {'role': 'user', 'content': 'x' * 4001}):
        assert client.post('/reflect', json={'prompt': 'Hello', 'messages': [message]}).status_code == 422


def test_release_guards_enforce_config_readiness_and_request_budget(monkeypatch):
    from app.config import Settings
    import app.rate_limit as limits
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        Settings(_env_file=None, environment='production', supabase_url='http://local', supabase_service_role_key='key')
    db = MagicMock()
    db.table.return_value.select.return_value.limit.return_value.execute.side_effect = RuntimeError('migration missing')
    app.dependency_overrides[get_db] = lambda: db
    assert TestClient(app).get('/ready').status_code == 503
    monkeypatch.setattr(limits, '_requests', {})
    monkeypatch.setattr(limits, 'monotonic', lambda: 10)
    for _ in range(60):
        limits.check_reflect_limit('owner')
    with pytest.raises(HTTPException) as failure:
        limits.check_reflect_limit('owner')
    assert failure.value.status_code == 429
    limits.check_reflect_limit('other')
    monkeypatch.setattr(limits, 'monotonic', lambda: 3611)
    limits.check_reflect_limit('owner')


def test_busy_pipeline_rejects_without_reserving_usage():
    from app.main import _pipeline_slot
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = None
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: 'owner'
    _pipeline_slot.acquire()
    try:
        with patch('app.main.complete_recording') as reserve:
            response = TestClient(app).post('/sessions', files={'audio': ('test.wav', b'audio', 'audio/wav')})
        assert response.status_code == 503
        reserve.assert_not_called()
    finally:
        _pipeline_slot.release()


def test_deleted_recording_replay_never_reserves_usage_or_calls_ai():
    from uuid import uuid5, NAMESPACE_URL
    deleted_id = str(uuid5(NAMESPACE_URL, 'mirra:owner:old-recording'))
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = {'debrief_id': deleted_id}
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: 'owner'
    with patch('app.main.complete_recording') as reserve, patch('app.main.coordinator.run') as process:
        response = TestClient(app).post('/sessions', data={'recording_id': 'old-recording'}, files={'audio': ('test.wav', b'audio', 'audio/wav')})
    assert response.status_code == 410
    reserve.assert_not_called()
    process.assert_not_called()


def test_unhandled_provider_error_does_not_log_conversation_content(caplog):
    db = MagicMock()
    db.auth.admin.delete_user.side_effect = RuntimeError('private-message-marker')
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: 'owner'
    response = TestClient(app).delete('/account', headers={'Authorization': 'Bearer fixture'})
    assert response.status_code == 500
    assert response.headers['cache-control'] == 'private, no-store'
    assert 'private-message-marker' not in caplog.text
    assert 'RuntimeError' in caplog.text

def test_readiness_rejects_missing_search_rpc_without_reading_user_history(monkeypatch):
    import app.main as main
    monkeypatch.setattr(main.settings, 'openai_api_key', 'fixture')
    db = MagicMock()
    db.rpc.side_effect = [MagicMock(), RuntimeError('missing search grant')]
    assert main.ready(db).status_code == 503
    name, params = db.rpc.call_args.args
    assert name == 'search_conversations'
    assert params['before_at'] == params['since_at']
    assert params['before_id'] == params['owner_id'] == '00000000-0000-0000-0000-000000000000'
    db.rpc.side_effect = None
    assert main.ready(db)['status'] == 'ready'


def test_readiness_matches_client_project_and_terms_without_exposing_secrets(monkeypatch):
    from hashlib import sha256
    import app.main as main
    monkeypatch.setattr(main.settings, 'supabase_url', 'https://project.supabase.co/')
    monkeypatch.setattr(main.settings, 'free_tier_cap', 7)
    monkeypatch.setattr(main.settings, 'openai_api_key', 'fixture')
    assert main.ready(MagicMock()) == {
        'status': 'ready',
        'auth_project': sha256(b'https://project.supabase.co').hexdigest(),
        'monthly_debrief_limit': 7,
    }


def test_auth_and_private_errors_are_not_cacheable():
    client = TestClient(app)
    with patch("app.main._auth_provider_settings", return_value={}):
        policy = client.get("/auth/status")
    assert policy.status_code == 200
    assert policy.headers["cache-control"] == "private, no-store"
    response = client.get("/account/export", headers={"Authorization": "Bearer expired-fixture"})
    assert response.status_code == 401
    assert response.headers["cache-control"] == "private, no-store"
