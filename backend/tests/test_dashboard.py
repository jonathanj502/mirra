import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from threading import Barrier, Event
from unittest.mock import MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import OpenAI

from app.auth import verify_token
from app.dashboard import build_profile_summary, build_progress, conversation_item, fallback_reflection, talk_listen_percent
from app.db import get_db
from app.main import app
from app.models.dashboard import ReflectRequest
from app.pipeline import cancellation


class _FrozenDatetime(datetime):
    """datetime.now() pinned to the same week as ROW_1/ROW_2, real otherwise."""

    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 7, 9, 12, 0, tzinfo=tz or timezone.utc)


ROW_1 = {
    "id": "00000000-0000-0000-0000-000000000101",
    "session_id": "session-101",
    "user_id": "user-1",
    "created_at": "2026-07-07T18:30:00+00:00",
    "observation": "You asked great questions.",
    "pattern_to_reduce": "Jumping in early.",
    "thing_to_try_next": "Try one breath before answering.",
    "stats": {
        "talk_listen_ratio": 0.55,
        "question_count": 9,
        "interruption_count": 1,
        "average_turn_offset_ms": 220,
        "turn_offset_series": [{"t": "00:04", "ms": 220}],
        "session_duration_minutes": 20.0,
        "user_speech_duration_minutes": 11.0,
        "estimated_wpm": 132.0,
        "energy_score": 76,
        "energy_axes": [0.8, 0.7, 0.6],
        "lsm_score": 0.74,
        "unique_word_count": 30,
        "total_word_count": 50,
        "filler_counts": [{"phrase": "you know", "count": 1}, {"phrase": "i mean", "count": 1}],
        "metadata": {"title": "Coffee with Maya"},
    },
    "transcript": "Honestly, what was that like? I mean, you know, what changed?",
}

ROW_2 = {
    "id": "00000000-0000-0000-0000-000000000102",
    "session_id": "session-102",
    "user_id": "user-1",
    "created_at": "2026-07-08T18:30:00+00:00",
    "observation": "You spoke for most of the conversation.",
    "pattern_to_reduce": "Long monologues.",
    "thing_to_try_next": "Ask one follow-up question.",
    "stats": {
        "talk_listen_ratio": 2.0,
        "question_count": 2,
        "interruption_count": 3,
        "average_turn_offset_ms": 160,
        "turn_offset_series": [{"t": "00:04", "ms": 160}],
        "session_duration_minutes": 40.0,
        "user_speech_duration_minutes": 28.0,
        "estimated_wpm": 145.0,
        "energy_score": 44,
        "energy_axes": [0.4, 0.5, 0.6],
        "lsm_score": 0.61,
        "unique_word_count": 40,
        "total_word_count": 100,
    },
    "transcript": "Like actually this was kind of a long update.",
}


@dataclass
class _Result:
    data: object


@pytest.fixture
def reflection_api(monkeypatch):
    monkeypatch.setattr("app.reflection.settings.openai_api_key", "test-openai-key")
    response = httpx.Response(200, json={
        "id": "resp_test", "object": "response", "created_at": 1,
        "model": "gpt-4.1-mini", "status": "completed", "parallel_tool_calls": True,
        "tool_choice": "auto", "tools": [],
        "output": [{"id": "msg_test", "type": "message", "role": "assistant", "status": "completed",
                    "content": [{"type": "output_text", "text": "A focused reply.", "annotations": []}]}],
    })
    handler = MagicMock(return_value=response)
    handler.send_attempt = MagicMock()

    def client(**kwargs):
        assert kwargs["api_key"] == "test-openai-key"
        assert kwargs["max_retries"] == 2
        assert "http_client" in kwargs
        return OpenAI(**kwargs)

    def transport(**kwargs):
        kwargs["event_hooks"]["request"].insert(0, handler.send_attempt)
        return httpx.Client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr("app.pipeline.cancellation.DefaultHttpxClient", transport)
    monkeypatch.setattr("app.reflection.OpenAI", client)
    return handler


class _Table:
    def __init__(self, name: str, rows: list[dict], used: int, settings_row: dict | None = None):
        self.name = name
        self.rows = rows
        self.used = used
        self.settings_row = settings_row
        self.filters: list[tuple[str, object]] = []
        self.single = False
        self.start = 0
        self.end: int | None = None
        self.desc = False

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, key, value):
        self.filters.append((key, value))
        return self

    def order(self, _key, desc=False):
        self.desc = desc
        return self

    def range(self, start, end):
        self.start = start
        self.end = end
        return self

    def maybe_single(self):
        self.single = True
        return self

    def execute(self):
        if self.name == "debrief_usage":
            return _Result({"count": self.used} if self.used else None)
        if self.name == "user_settings":
            return _Result(self.settings_row)

        rows = self.rows
        for key, value in self.filters:
            rows = [row for row in rows if str(row.get(key)) == str(value)]
        rows = sorted(rows, key=lambda row: row["created_at"], reverse=self.desc)
        if self.single:
            return _Result(rows[0] if rows else None)
        end = self.end if self.end is not None else len(rows) - 1
        return _Result(rows[self.start : end + 1])


class _Db:
    def __init__(self, rows: list[dict], used: int = 2, settings_row: dict | None = None):
        self.rows = rows
        self.used = used
        self.settings_row = settings_row
        self.auth = MagicMock()
        self.auth.admin.get_user_by_id.return_value.user.id = "user-1"

    def table(self, name: str):
        return _Table(name, self.rows, self.used, self.settings_row)


def _client(rows: list[dict], used: int = 2, settings_row: dict | None = None) -> TestClient:
    app.dependency_overrides[get_db] = lambda: _Db(rows, used, settings_row)
    app.dependency_overrides[verify_token] = lambda: "user-1"
    return TestClient(app)


def teardown_function():
    app.dependency_overrides.clear()


def test_conversation_item_uses_metadata_title_and_ratio_conversion():
    item = conversation_item(ROW_2)
    assert item.title == "You spoke for most of the conversation"
    assert item.talk_listen_percent == 67
    assert item.tone == "coral"


@pytest.mark.parametrize("ratio, percent", [(0, 0), (0.5, 33), (1, 50), (2, 67), (99, 99)])
def test_talk_listen_ratio_converts_to_share(ratio, percent):
    assert talk_listen_percent({"stats": {"talk_listen_ratio": ratio}}) == percent


def test_balanced_conversation_is_not_marked_as_talking_too_much():
    row = {**ROW_1, "stats": {**ROW_1["stats"], "talk_listen_ratio": 1}}
    item = conversation_item(row)
    assert item.talk_listen_percent == 50
    assert item.tone == "sage"


def test_build_progress_groups_daily_minutes_and_fillers():
    with patch("app.dashboard.datetime", _FrozenDatetime):
        progress = build_progress([ROW_1, ROW_2], max_weeks=1)
    week = progress.weeks[0]
    assert week.conversation_count == 2
    assert week.daily_minutes[1] == 20.0
    assert week.daily_minutes[2] == 40.0
    assert week.daily_questions[1] == 9
    assert week.daily_open_questions[1] == 2
    assert week.daily_closed_questions[1] == 0
    assert week.daily_open_questions[2] == 0
    assert week.daily_closed_questions[2] == 2
    assert week.daily_interruptions[2] == 3
    assert week.daily_turn_offsets[1] == 220
    assert week.daily_turn_offsets[2] == 160
    assert week.total_questions == 11
    assert week.total_open_questions == 2
    assert week.total_closed_questions == 2
    assert week.average_questions == 5.5
    assert week.average_turn_offset_ms == 190
    assert week.energy_score == 60
    assert week.energy_axes == [0.6, 0.6, 0.6]
    assert week.lsm_average == 0.675
    assert week.vocabulary_unique_words == 70
    assert week.vocabulary_total_words == 150
    assert week.vocabulary_richness == 0.467
    assert week.conversations[0].title == "You spoke for most of the conversation"
    assert week.conversations[0].energy_score == 44
    assert week.conversations[0].lsm_score == 0.61
    assert any(item.phrase == "you know" for item in week.top_fillers)
    assert week.wins == [ROW_2["observation"], ROW_1["observation"]]
    assert week.nudges == [ROW_2["pattern_to_reduce"], ROW_1["pattern_to_reduce"]]


def test_zero_turn_gap_is_present_but_absent_timing_is_not_fabricated():
    row = {**ROW_1, "stats": {**ROW_1["stats"], "average_turn_offset_ms": 0,
                            "turn_offset_series": [{"t": "00:04", "ms": 0}]}}
    with patch("app.dashboard.datetime", _FrozenDatetime):
        assert build_progress([row]).weeks[0].daily_turn_offsets[1] == 0
        row["stats"]["turn_offset_series"] = []
        assert build_progress([row]).weeks[0].daily_turn_offsets[1] is None


def test_build_profile_summary_rolls_up_usage():
    summary = build_profile_summary([ROW_1, ROW_2], {"used_this_month": 2, "remaining": 3, "resets_at": "2026-08-01T00:00:00+00:00"})
    assert summary.total_conversations == 2
    assert summary.total_minutes == 60.0
    assert summary.average_questions == 5.5
    assert summary.used_this_month == 2


def test_legacy_diarized_word_details_never_include_other_speakers():
    stats = {key: value for key, value in ROW_1["stats"].items()
             if key not in {"unique_word_count", "total_word_count", "filler_counts"}}
    stats["metadata"] = {"diarization": {"user_speaker": "A"}}
    row = {**ROW_1, "stats": stats,
           "transcript": "Speaker B: Like like other words.\nSpeaker A: Hello hello. Why?"}
    result = _client([row]).get(f"/debriefs/{row['id']}").json()["stats"]
    assert result["total_word_count"] == 3
    assert result["unique_word_count"] == 2
    assert result["filler_counts"] == []
    assert result["other_speech_duration_minutes"] is None
    with patch("app.dashboard.datetime", _FrozenDatetime):
        week = build_progress([row]).weeks[0]
        assert week.vocabulary_total_words == 3
        assert week.top_fillers == []
    stats["metadata"] = {}
    result = _client([row]).get(f"/debriefs/{row['id']}").json()["stats"]
    assert result["total_word_count"] == 0
    assert result["filler_counts"] == []


def test_debrief_detail_returns_owned_row():
    r = _client([ROW_1]).get("/debriefs/00000000-0000-0000-0000-000000000101")
    assert r.status_code == 200
    assert r.json()["id"] == ROW_1["id"]
    assert r.json()["stats"]["open_question_count"] == 2
    assert r.json()["stats"]["closed_question_count"] == 0
    assert r.json()["stats"]["filler_counts"][0] == {"phrase": "you know", "count": 1}


def test_debrief_detail_404s_missing_row():
    r = _client([]).get("/debriefs/00000000-0000-0000-0000-000000000101")
    assert r.status_code == 404


def test_profile_summary_endpoint():
    r = _client([ROW_1, ROW_2], used=4).get("/profile/summary")
    assert r.status_code == 200
    assert r.json()["total_conversations"] == 2
    assert r.json()["remaining"] == 1


def test_progress_endpoint():
    with patch("app.dashboard.datetime", _FrozenDatetime):
        r = _client([ROW_1, ROW_2]).get("/analytics/progress?weeks=1")
    assert r.status_code == 200
    body = r.json()
    assert body["weeks"][0]["conversation_count"] == 2
    assert body["weeks"][0]["conversations"][0]["id"] == ROW_2["id"]


def test_reflect_fallback_without_model(monkeypatch, reflection_api):
    monkeypatch.setattr("app.reflection.settings.openai_api_key", "")
    r = _client([ROW_1]).post("/reflect", json={"conversation_id": ROW_1["id"], "prompt": "How were my questions?"})
    assert r.status_code == 200
    assert r.json()["used_model"] is False
    assert "9 questions" in r.json()["reply"]
    reflection_api.assert_not_called()


def test_reflect_uses_openai_when_configured(reflection_api):
    r = _client([ROW_1]).post(
        "/reflect",
        json={
            "conversation_id": ROW_1["id"],
            "prompt": "What worked?",
            "messages": [{"role": "user", "content": "Can you help me reflect?"}],
        },
    )

    assert r.status_code == 200
    assert r.json() == {"reply": "A focused reply.", "used_model": True}
    reflection_api.assert_called_once()
    request = reflection_api.call_args.args[0]
    assert str(request.url) == "https://api.openai.com/v1/responses"
    assert request.headers["Authorization"] == "Bearer test-openai-key"
    body = json.loads(request.content)
    assert body["model"] == "gpt-4.1-mini"
    assert body["store"] is False
    assert body["input"][0]["role"] == "system"
    assert body["input"][1]["content"] == "Can you help me reflect?"
    assert "Coffee with Maya" in body["input"][-1]["content"]
    assert "Honestly, what was that like?" not in body["input"][-1]["content"]


@pytest.mark.parametrize("goal, guidance", [("assertiveness", "respectful boundaries"), ("confidence", "Preserve honest uncertainty")])
def test_reflect_uses_saved_coaching_and_privacy_settings(reflection_api, goal, guidance):
    settings_row = {
        "coaching_tone": "direct_practical",
        "coaching_goal": goal,
        "coaching_depth": "quick",
        "include_transcript_in_reflect": True,
    }
    r = _client([ROW_1], settings_row=settings_row).post(
        "/reflect",
        json={"conversation_id": ROW_1["id"], "prompt": "What should I do next?"},
    )

    assert r.status_code == 200
    body = json.loads(reflection_api.call_args.args[0].content)
    assert "direct, practical" in body["input"][0]["content"]
    assert "one short sentence" in body["input"][0]["content"]
    assert guidance in body["input"][0]["content"]
    assert "Never claim to know another person's perception" in body["input"][0]["content"]
    assert "no universal ideal talk/listen ratio" in body["input"][0]["content"]
    assert "Speaking-time share does not measure listening quality" in body["input"][0]["content"]
    assert "Speaker identity and timing are estimates" in body["input"][0]["content"]
    assert "Do not use em dashes" in body["input"][0]["content"]
    assert "Honestly, what was that like?" in body["input"][-1]["content"]


@pytest.mark.parametrize("failure", ["server_error", "empty", "incomplete"])
def test_reflect_falls_back_when_openai_cannot_reply(reflection_api, failure):
    if failure == "server_error":
        reflection_api.return_value = httpx.Response(500, json={"error": {"message": "Unavailable"}})
    else:
        body = reflection_api.return_value.json()
        if failure == "empty":
            body["output"] = []
        else:
            body["status"] = "incomplete"
        reflection_api.return_value = httpx.Response(200, json=body)
    r = _client([ROW_1]).post("/reflect", json={"conversation_id": ROW_1["id"], "prompt": "How were my questions?"})

    assert r.status_code == 200
    assert r.json()["used_model"] is False
    assert "9 questions" in r.json()["reply"]
    assert reflection_api.call_count == (3 if failure == "server_error" else 1)


@pytest.mark.parametrize("route", ["/reflect", "/reflect/week/2026-07-06"])
@pytest.mark.parametrize("missing", [True, False])
def test_coaching_requires_a_current_account_even_for_a_valid_cached_session(route, missing, reflection_api):
    from supabase_auth.errors import AuthApiError

    db = _Db([ROW_1])
    db.auth.admin.get_user_by_id.side_effect = (
        AuthApiError("Account removed", 404, "user_not_found") if missing else RuntimeError("offline")
    )
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[verify_token] = lambda: "user-1"
    reply = TestClient(app).post(route, json={"prompt": "What did I learn?"})
    assert reply.status_code == (401 if missing else 503)
    reflection_api.assert_not_called()
    assert not cancellation._active


@pytest.mark.parametrize("context", ["selected", "latest", "weekly"])
def test_deleted_context_stops_reflect_retries_and_does_not_substitute_a_reply(context, reflection_api):
    def first(_request):
        cancellation.cancel_recording("user-1", ROW_1["id"])
        return httpx.Response(503, headers={"Retry-After": "0.01"}, json={"error": {"message": "Unavailable"}})

    reflection_api.side_effect = first
    payload = {"prompt": "What did I learn?"}
    if context == "selected":
        payload["conversation_id"] = ROW_1["id"]
    path = "/reflect/week/2026-07-06" if context == "weekly" else "/reflect"
    with patch("app.dashboard.datetime", _FrozenDatetime):
        reply = _client([ROW_1]).post(path, json=payload)
    assert reply.status_code == 410
    assert "reply" not in reply.json()
    assert reflection_api.call_count == 1
    # The first retry stops at the send hook. No further SDK backoff.
    assert reflection_api.send_attempt.call_count == 2
    assert not cancellation._active


def test_deletion_during_latest_context_lookup_prevents_even_the_first_request(reflection_api):
    def during_lookup(*_, **kwargs):
        assert kwargs["include_transcript"] is False
        cancellation.cancel_recording("user-1", ROW_1["id"])
        return [ROW_1]

    with patch("app.main._fetch_debrief_rows", side_effect=during_lookup):
        result = _client([ROW_1]).post("/reflect", json={"prompt": "Practice with me."})
    assert result.status_code == 410
    reflection_api.assert_not_called()
    assert not cancellation._active


def test_unrelated_discard_during_latest_lookup_leaves_the_selected_context_available(reflection_api):
    def during_lookup(*_, **kwargs):
        cancellation.cancel_recording("user-1", ROW_2["id"])
        return [ROW_1]

    with patch("app.main._fetch_debrief_rows", side_effect=during_lookup):
        result = _client([ROW_1]).post("/reflect", json={"prompt": "Practice with me."})
    assert result.status_code == 200
    assert result.json()["used_model"] is True
    assert reflection_api.call_count == 1
    assert not cancellation._active


def test_deleting_an_account_stops_both_concurrent_chats_on_the_same_conversation(reflection_api):
    from fastapi import HTTPException
    from app.main import reflect

    ready = Barrier(3, timeout=12)
    finish = Event()

    def send(_request):
        ready.wait()
        assert finish.wait(12)
        return httpx.Response(503, headers={"Retry-After": "0.01"}, json={"error": {"message": "Retry"}})

    def ask():
        with pytest.raises(HTTPException) as gone:
            reflect(ReflectRequest(prompt="Practice with me.", conversation_id=ROW_1["id"]), "user-1", _Db([ROW_1]))
        return gone.value.status_code

    reflection_api.side_effect = send
    with ThreadPoolExecutor(max_workers=2) as pool:
        running = [pool.submit(ask) for _ in range(2)]
        try:
            ready.wait()
            cancellation.cancel_recording("user-2", ROW_1["id"])
            cancellation.cancel_recording("user-1", ROW_2["id"])
            assert len(cancellation._active) == 2
            assert not any(flag.is_set() for flag in cancellation._active)
            with patch("app.main.recording_jobs.remove_user") as remove:
                assert _client([]).delete("/account").status_code == 204
                remove.assert_called_once_with("user-1")
        finally:
            finish.set()
        assert [future.result() for future in running] == [410, 410]
    assert reflection_api.call_count == 2
    assert not cancellation._active


def test_fallback_reflection_handles_empty_context():
    reply = fallback_reflection([], "What worked?")
    assert "do not have a conversation" in reply


def test_offline_conversation_belongs_to_capture_week_and_uses_meaningful_title():
    old = {**ROW_1, "stats": {**ROW_1["stats"], "metadata": {
        "started_at": "2026-06-29T09:00:00Z", "title": "Recorded conversation",
    }}}
    with patch("app.dashboard.datetime", _FrozenDatetime):
        progress = build_progress([old])
    assert progress.weeks[0].conversation_count == 0
    assert progress.weeks[1].daily_minutes[0] == 20
    assert conversation_item(old).title != "Recorded conversation"
    for invalid in ("bad", "2099-01-01T00:00:00Z"):
        old["stats"]["metadata"]["started_at"] = invalid
        assert conversation_item(old).created_at == datetime.fromisoformat(ROW_1["created_at"])


def test_weekly_reflection_only_sends_the_selected_accounts_weekly_metrics(reflection_api):
    older = {**ROW_1, "stats": {**ROW_1["stats"], "metadata": {"started_at": "2026-06-29T12:00:00Z"}}}
    foreign = {**older, "user_id": "user-2", "id": "00000000-0000-0000-0000-000000000105"}
    client = _client([older, ROW_2, foreign], settings_row={"include_transcript_in_reflect": True})
    with patch("app.dashboard.datetime", _FrozenDatetime):
        for week_key, count in [("2026-06-29", 9), ("2026-07-06", 2)]:
            reply = client.post(f"/reflect/week/{week_key}", json={"prompt": "What should I practice?"})
            assert reply.status_code == 200
            context = json.loads(reflection_api.call_args.args[0].content)["input"][-1]["content"]
            assert week_key in context and f"Estimated questions: {count}." in context
            for row in [ROW_1, ROW_2]:
                for field in ("transcript", "observation", "id", "thing_to_try_next"):
                    assert row[field] not in context


def test_weekly_reflection_never_substitutes_the_latest_conversation(monkeypatch, reflection_api):
    client = _client([ROW_1])
    with patch("app.dashboard.datetime", _FrozenDatetime):
        assert client.post("/reflect/week/2026-06-29", json={"prompt": "Missing"}).status_code == 404
        assert client.post("/reflect/week/2026-07-07", json={"prompt": "Tuesday"}).status_code == 422
        assert client.post("/reflect/week/2026-07-06", json={
            "prompt": "Ambiguous", "conversation_id": ROW_1["id"],
        }).status_code == 422
        monkeypatch.setattr("app.reflection.settings.openai_api_key", "")
        assert client.post("/reflect/week/2026-07-06", json={"prompt": "Offline"}).status_code == 503
    reflection_api.assert_not_called()


def test_progress_and_profile_count_every_page_without_exposing_transcripts():
    rows = [{**ROW_1, "id": f"00000000-0000-4000-8000-{idx:012}"} for idx in range(501)]
    client = _client(rows)
    assert client.get("/profile/summary").json()["total_conversations"] == 501
    with patch("app.dashboard.datetime", _FrozenDatetime):
        response = client.get("/analytics/progress?weeks=1")
    assert response.json()["weeks"][0]["conversation_count"] == 501
    assert ROW_1["transcript"] not in response.text
