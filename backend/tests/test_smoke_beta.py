from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest

from scripts import smoke_beta, temporary_account


@pytest.mark.parametrize("change", [None, "duration", "speaker", "model", "marker"])
def test_full_length_smoke_checks_duration_model_speakers_and_content(change):
    debrief = {"transcript": "Speaker A: Copper lantern. Speaker B: Purple lighthouse.", "stats": {
        "session_duration_minutes": 23.333,
        "metadata": {"diarization": {"model": "gpt-4o-transcribe-diarize", "speaker_count": 2}},
    }}
    if change == "duration":
        debrief["stats"]["session_duration_minutes"] = 20
    elif change == "speaker":
        debrief["stats"]["metadata"]["diarization"]["speaker_count"] = 1
    elif change == "model":
        debrief["stats"]["metadata"]["diarization"]["model"] = "other"
    elif change == "marker":
        debrief["transcript"] = "Copper lantern."
    if change:
        with pytest.raises(AssertionError):
            smoke_beta.check_transcription(debrief, 1400, ["copper lantern", "purple lighthouse"], 2)
    else:
        smoke_beta.check_transcription(debrief, 1400, ["COPPER  lantern", "purple lighthouse"], 2)


@pytest.mark.parametrize("own_account,valid_id,lookup_status", [
    (False, True, 200), (True, True, 200), (True, False, 200), (True, True, 503),
])
def test_smoke_cleanup_requires_authoritative_matching_test_account(monkeypatch, tmp_path, own_account, valid_id, lookup_status):
    audio = tmp_path / "synthetic.m4a"
    audio.write_bytes(b"test input; pipeline is not reached")
    monkeypatch.setattr("sys.argv", ["smoke_beta", "--url", "https://backend.invalid", "--audio", str(audio)])
    user_id = str(uuid4()) if valid_id else "../existing-user"
    client = MagicMock()
    client.__enter__.return_value = client
    generated_email = None

    def response(payload, status=200):
        return httpx.Response(status, json=payload, request=httpx.Request("GET", "https://test.supabase.co"))

    def request(method, path, **kwargs):
        if path == "/health":
            return response({"status": "ok"})
        if path == "/auth/status":
            return response({"username_password_ready": True})
        assert path == "/auth/username/sign-in"
        raise RuntimeError("Stop after account validation")

    def provision(url, **kwargs):
        nonlocal generated_email
        assert url.endswith("/auth/v1/admin/users")
        generated_email = kwargs["json"]["email"]
        return response({"id": user_id})

    monkeypatch.setattr(smoke_beta.httpx, "post", provision)

    client.request.side_effect = request
    monkeypatch.setattr(smoke_beta.httpx, "Client", lambda **kwargs: client)
    lookup = MagicMock(side_effect=lambda *args, **kwargs: response({
        "id": user_id, "email": generated_email if own_account else "existing-user@example.com",
    }, lookup_status))
    delete = MagicMock(return_value=response({}))
    monkeypatch.setattr(smoke_beta.httpx, "get", lookup)
    monkeypatch.setattr(smoke_beta.httpx, "delete", delete)

    expected_error = ValueError if not valid_id else httpx.HTTPStatusError if lookup_status != 200 else RuntimeError
    with pytest.raises(expected_error):
        smoke_beta.main()
    assert lookup.call_count == int(valid_id)
    can_delete = own_account and valid_id and lookup_status == 200
    assert delete.call_count == int(can_delete)
    if valid_id:
        assert lookup.call_args.args[0] == temporary_account.settings.supabase_url.rstrip("/") + "/auth/v1/admin/users/" + user_id
    if can_delete:
        assert delete.call_args.args[0] == lookup.call_args.args[0]
