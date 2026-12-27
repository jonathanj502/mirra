from unittest.mock import MagicMock

from fastapi.testclient import TestClient

from app.auth import verify_token
from app.db import get_db
from app.main import app

SAMPLE = {
    "id": "00000000-0000-0000-0000-000000000001",
    "session_id": "session-1",
    "user_id": "user-1",
    "created_at": "2026-06-27T00:00:00+00:00",
    "observation": "You asked great questions.",
    "pattern_to_reduce": "Interrupting before the other person finishes.",
    "thing_to_try_next": "Wait 2 seconds before responding.",
    "stats": {
        "talk_listen_ratio": 0.6,
        "question_count": 3,
        "interruption_count": 1,
        "session_duration_minutes": 10.0,
        "user_speech_duration_minutes": 6.0,
        "estimated_wpm": 130.0,
    },
    "transcript": None,
}


def _db(rows: list) -> MagicMock:
    db = MagicMock()
    result = MagicMock()
    result.data = rows
    db.table.return_value.select.return_value.eq.return_value.order.return_value.order.return_value.range.return_value.execute.return_value = result
    return db


def _client(rows: list) -> TestClient:
    app.dependency_overrides[get_db] = lambda: _db(rows)
    app.dependency_overrides[verify_token] = lambda: "user-1"
    return TestClient(app)


def teardown_function():
    app.dependency_overrides.clear()


def test_debriefs_returns_list():
    r = _client([SAMPLE]).get("/debriefs")
    assert r.status_code == 200
    data = r.json()
    assert len(data) == 1
    assert data[0]["observation"] == SAMPLE["observation"]


def test_debriefs_empty():
    r = _client([]).get("/debriefs")
    assert r.status_code == 200
    assert r.json() == []


def test_debriefs_pagination_params():
    db = _db([])
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: "user-1"
    TestClient(app).get("/debriefs?limit=10&offset=20")
    db.table.return_value.select.return_value.eq.return_value.order.return_value.order.return_value.range.assert_called_once_with(20, 29)


def test_delete_debrief_is_scoped_idempotent_and_validates_id():
    own_id = SAMPLE["id"]
    other_id = "00000000-0000-0000-0000-000000000002"
    kept_id = "00000000-0000-0000-0000-000000000003"
    rows = [
        {"id": own_id, "user_id": "user-1", "transcript": "private transcript"},
        {"id": other_id, "user_id": "user-2"},
        {"id": kept_id, "user_id": "user-1"},
    ]
    db = MagicMock()
    query = db.rpc.return_value
    def rpc(name, arguments):
        assert name == 'delete_debrief_permanently'
        assert arguments['owner_id'] == 'user-1'
        rows[:] = [row for row in rows if not (row['user_id'] == arguments['owner_id'] and row['id'] == arguments['target_id'])]
        return query
    db.rpc.side_effect = rpc
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: "user-1"
    client = TestClient(app)

    assert client.delete(f"/debriefs/{other_id}").status_code == 204
    assert len(rows) == 3
    response = client.delete(f"/debriefs/{own_id}")
    assert response.status_code == 204 and response.content == b""
    assert rows == [{"id": other_id, "user_id": "user-2"}, {"id": kept_id, "user_id": "user-1"}]
    assert client.delete(f"/debriefs/{own_id}").status_code == 204
    assert client.delete("/debriefs/not-a-uuid").status_code == 422
    assert query.execute.call_count == 3
    # Deletion never touches usage counters or any other account data.
    db.table.assert_not_called()


def test_delete_requires_auth_and_does_not_report_database_failure_as_success():
    db = MagicMock()
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    assert client.delete(f'/debriefs/{SAMPLE["id"]}').status_code == 401
    db.table.assert_not_called()

    app.dependency_overrides[verify_token] = lambda: "user-1"
    db.rpc.return_value.execute.side_effect = RuntimeError("database unavailable")
    response = client.delete(f'/debriefs/{SAMPLE["id"]}')
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


def test_mobile_history_omits_transcript_even_if_storage_returns_one():
    row = {**SAMPLE, "transcript": "Synthetic speech"}
    response = _client([row]).get("/debriefs?include_transcript=false&offset=25&limit=25")
    assert response.status_code == 200
    assert response.json()[0]["transcript"] is None
    assert _client([row]).get("/debriefs").json()[0]["transcript"] == row["transcript"]


def test_search_uses_verified_owner_and_returns_only_bounded_result_fields():
    db = MagicMock()
    rows = [{**SAMPLE, "id": f"00000000-0000-4000-8000-{i:012}", "title": "Meet",
             "source": "transcript", "excerpt": "Meet Ada", "match_start": 5,
             "match_length": 3, "passage": 45, "transcript": "never returned"} for i in range(21)]
    db.rpc.return_value.execute.return_value.data = rows
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: "owner-only"
    client = TestClient(app)
    body = {"query": "  Ada   C++ %_", "source": "transcript", "days": 30}
    response = client.post("/debriefs/search", json=body)
    assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
    data = response.json()
    assert len(data["items"]) == 20 and data["next"]["id"] == rows[19]["id"]
    assert "never returned" not in response.text
    name, args = db.rpc.call_args.args
    assert name == "search_conversations" and args["owner_id"] == "owner-only"
    assert args["terms"] == ["Ada", "C++", "%_"] and args["since_at"]
    db.rpc.return_value.execute.return_value.data = rows[20:]
    response = client.post("/debriefs/search", json={**body, "before": data["next"]})
    assert response.json()["next"] is None
    assert db.rpc.call_args.args[1]["before_id"] == rows[19]["id"]


def test_search_rejects_owner_override_unsafe_input_and_missing_auth():
    db = MagicMock()
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    assert client.post("/debriefs/search", json={"query": "x"}).status_code in (401, 403)
    app.dependency_overrides[verify_token] = lambda: "owner"
    for invalid in [{"query": " "}, {"query": "x" * 121}, {"query": "a " * 13},
                    {"query": "a\0b"}, {"owner_id": "other"}, {"source": "wrong"}, {"days": -1}]:
        assert client.post("/debriefs/search", json={"query": "x", **invalid}).status_code == 422
    db.rpc.assert_not_called()


def test_coaching_title_fetch_never_selects_transcript():
    db = MagicMock()
    scoped = db.table.return_value.select.return_value.eq.return_value.eq.return_value
    scoped.maybe_single.return_value.execute.return_value.data = {**SAMPLE, "transcript": "private"}
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: "user-1"
    response = TestClient(app).get("/debriefs/" + SAMPLE["id"] + "?include_transcript=false")
    assert response.status_code == 200 and response.json()["transcript"] is None
    columns = db.table.return_value.select.call_args.args[0]
    assert "stats" in columns and "*" not in columns and "transcript" not in columns
    db.table.return_value.select.return_value.eq.assert_called_once_with("user_id", "user-1")


def test_search_rate_limit_scopes_only_timestamps_to_owner(monkeypatch):
    from app import rate_limit
    from collections import deque

    now = 1_000
    attempts = {"first": deque([now] * 60)}
    monkeypatch.setattr(rate_limit, "_searches", attempts)
    monkeypatch.setattr(rate_limit, "monotonic", lambda: now)
    db = MagicMock()
    db.rpc.return_value.execute.return_value.data = []
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: "first"
    client = TestClient(app)
    query = {"query": "private topic"}
    limited = client.post("/debriefs/search", json=query)
    assert limited.status_code == 429 and limited.headers["Retry-After"] == "60"
    db.rpc.assert_not_called()
    app.dependency_overrides[verify_token] = lambda: "second"
    assert client.post("/debriefs/search", json=query).status_code == 200
    assert attempts["second"] == deque([now])
    now += 60
    app.dependency_overrides[verify_token] = lambda: "first"
    assert client.post("/debriefs/search", json=query).status_code == 200
    assert attempts["first"] == deque([now])
