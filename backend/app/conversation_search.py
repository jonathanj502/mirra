"""Literal, owner-only search. Keep user words out of request URLs and logs."""
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator
from supabase import Client

from app.auth import verify_token
from app.db import get_db
from app.rate_limit import check_search_limit

router = APIRouter()
PAGE = 20


class Cursor(BaseModel):
    at: AwareDatetime
    id: UUID


class SearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=120)
    source: Literal["all", "debrief", "transcript"] = "all"
    days: Literal[7, 30, 365] | None = None
    before: Cursor | None = None

    @field_validator("query")
    @classmethod
    def validate_query(cls, value: str):
        if not 1 <= len(value.split()) <= 12 or "\x00" in value:
            raise ValueError("Use one to twelve words")
        return value


class SearchMatch(BaseModel):
    id: UUID
    created_at: datetime
    title: str
    source: Literal["title", "observation", "pattern", "next", "transcript"]
    excerpt: str
    match_start: int
    match_length: int
    passage: int | None


class SearchPage(BaseModel):
    items: list[SearchMatch]
    next: Cursor | None


@router.post("/debriefs/search", response_model=SearchPage)
def search_conversations(
    request: SearchRequest, response: Response,
    user_id: str = Depends(verify_token), db: Client = Depends(get_db),
):
    check_search_limit(user_id)
    response.headers["Cache-Control"] = "private, no-store"
    since = datetime.now(timezone.utc) - timedelta(days=request.days) if request.days else None
    rows = db.rpc("search_conversations", {
        "owner_id": user_id,
        "terms": request.query.split(),
        "source_filter": request.source,
        "since_at": since.isoformat() if since else None,
        "before_at": request.before.at.isoformat() if request.before else None,
        "before_id": str(request.before.id) if request.before else None,
    }).execute().data or []
    last = rows[PAGE - 1] if len(rows) > PAGE else None
    return {"items": rows[:PAGE], "next": {"at": last["created_at"], "id": last["id"]} if last else None}
