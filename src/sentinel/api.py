"""Same-origin local HTTP adapter. All business decisions stay in Python services."""

import sqlite3
from contextvars import ContextVar
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import Field, JsonValue
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from sentinel import map as supply_map
from sentinel.application import Application
from sentinel.chat import Chat, ChatRequest, ChatResponse
from sentinel.config import AS_OF
from sentinel.demo import COOKIE, SESSION_SECONDS, DemoSessions, configured_origin
from sentinel.map_import import Confirm, ImportedMaps, Upload, preview
from sentinel.nlq.registry import ENTITIES
from sentinel.published import Published
from sentinel.published_contracts import (
    PublishedCoverage,
    PublishedForecast,
    PublishedLateness,
    PublishedScore,
)
from sentinel.state import Conflict, IntegrityFailure
from sentinel.tasks import StrictModel, Task


class Recommendation(StrictModel):
    id: str
    label: str
    text: str
    target_row_ids: list[str]
    target_id: str | None = None


class ForecastPoint(StrictModel):
    date: str
    forecast: float
    baseline: float


class Forecast(StrictModel):
    method: str
    history_days: int
    points: list[ForecastPoint]


class Analysis(StrictModel):
    analysis_id: str
    state: Literal["success", "empty", "uncertain", "error"]
    task: Task | None
    interpretation: str
    plan: dict[str, JsonValue]
    reference_date: str
    dataset_fingerprint: str
    evidence_id: str | None
    row_count: int
    message: str
    warnings: list[str]
    rows: list[dict[str, JsonValue]]
    recommendations: list[Recommendation]
    forecast: Forecast | None
    elapsed_ms: float
    forecast_context: dict[str, JsonValue] | None = None
    quality: dict[str, JsonValue] | None = None
    targets: list[dict[str, JsonValue]] = []


class ProposalRequest(StrictModel):
    key: str = Field(min_length=1, max_length=128)
    analysis_id: str
    recommendation_id: str
    reviewer: str = Field(min_length=1, max_length=100)
    text: str = Field(min_length=1, max_length=2000)


class DecisionRequest(StrictModel):
    key: str = Field(min_length=1, max_length=128)
    decision: Literal["edit", "approve", "reject"]
    reviewer: str = Field(min_length=1, max_length=100)
    expected_revision: int = Field(ge=1)
    text: str | None = Field(default=None, max_length=2000)


class Action(StrictModel):
    id: str
    analysis_id: str
    recommendation_id: str
    evidence_id: str
    target_row_ids: list[str]
    state: Literal["pending", "approved_simulation", "rejected"]
    revision: int
    text: str
    reviewer: str
    simulated_action_only: Literal[True]
    external_action_executed: Literal[False]


class History(StrictModel):
    verified: bool
    chain_verified: bool = True
    projections_verified: bool = True
    event_count: int
    head_hash: str
    events: list[dict[str, JsonValue]]
    actions: list[Action]
    summaries: dict[str, dict[str, JsonValue]] = {}


class Evidence(StrictModel):
    id: str
    snapshot_id: str
    source_id: str | None = None
    sql: str
    parameters: dict[str, JsonValue]
    rows: list[dict[str, JsonValue]]
    row_ids: list[str]
    dataset_fingerprint: str
    reference_date: str
    versions: dict[str, JsonValue]
    truncated: bool
    included_count: int
    excluded_count: int
    offset: int
    total: int
    verified: bool


class SourceRecord(StrictModel):
    id: str
    target_id: str
    kind: Literal["shipment", "supplier", "supplier_event", "inventory", "demand"]
    membership: Literal["in_scope", "unassignable"]
    disposition: Literal["included", "excluded", "unassignable"]
    contribution: str | None
    reasons: list[str]
    record: dict[str, JsonValue]


class SourcePage(StrictModel):
    available: bool
    message: str
    source_id: str | None
    target: dict[str, JsonValue] | None
    period: dict[str, str] | None
    reference_date: str
    total: int
    offset: int
    records: list[SourceRecord]


class Catalog(StrictModel):
    reference_date: str
    dataset_fingerprint: str
    entities: dict[str, dict[str, list[str]]]
    synthetic: Literal[True]
    application_version: str
    public_demo: bool = False


def create_app(database, state, static_dir=None, *, demo_dir=None, forecast_cache=None):
    public = demo_dir is not None
    service = Application(
        database, state, forecast_cache=forecast_cache, query_timeout=15.0 if public else 3.0
    )
    app = FastAPI(title="Sentinel", version="1.0", docs_url=None, redoc_url=None)
    app.state.service = service
    public_origin, host = configured_origin() if public else (None, None)
    sessions = DemoSessions(demo_dir, service) if public else None
    current = ContextVar("sentinel_workspace", default=None)
    published = Published(enabled=not public)
    chat = Chat()
    imported_maps = ImportedMaps(state)

    def workspace():
        scoped = current.get()
        return scoped[0] if scoped else service

    def maps():
        scoped = current.get()
        return scoped[1] if scoped else imported_maps

    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=[host] if public else ["127.0.0.1", "localhost", "testserver"],
    )

    @app.middleware("http")
    async def local_boundary(request: Request, call_next):
        write = request.method in {"POST", "PUT", "PATCH", "DELETE"}
        if public and request.url.path.startswith("/api/published"):
            return JSONResponse(
                {"detail": "Published data is available locally only."}, status_code=404
            )
        if write:
            origin = request.headers.get("origin")
            expected = public_origin or f"{request.url.scheme}://{request.headers.get('host')}"
            if (public or origin) and origin != expected:
                return JSONResponse(
                    {"detail": "Use the Sentinel application origin."}, status_code=403
                )
            if request.headers.get("x-sentinel-client") != "workspace":
                return JSONResponse(
                    {"detail": "A Sentinel workspace request is required."}, status_code=403
                )
            limit = (
                132000
                if request.url.path in {"/api/imported-maps/preview", "/api/imported-maps/confirm"}
                else 16384
            )
            content_length = request.headers.get("content-length", "")
            if (public or limit > 16384) and not content_length:
                return JSONResponse(
                    {"detail": "A bounded upload length is required."}, status_code=411
                )
            if content_length and (
                not content_length.isdecimal()
                or len(content_length) > 8
                or int(content_length) > limit
            ):
                return JSONResponse(
                    {"detail": "Request exceeds the local input limit."}, status_code=413
                )
            if len(await request.body()) > limit:
                return JSONResponse(
                    {"detail": "Request exceeds the local input limit."}, status_code=413
                )
        fresh = None
        if sessions and (request.url.path == "/" or request.url.path.startswith("/api/")):
            try:
                identity, created = await run_in_threadpool(
                    sessions.resolve,
                    request.cookies.get(COOKIE),
                    not write and request.url.path in {"/", "/api/catalog"},
                )
                if write:
                    await run_in_threadpool(sessions.allow_write, identity)
                value = await run_in_threadpool(sessions.workspace, identity)
            except HTTPException as error:
                return JSONResponse(
                    {"detail": error.detail}, status_code=error.status_code, headers=error.headers
                )
            token = current.set((*value, identity))
            try:
                response = await call_next(request)
            finally:
                current.reset(token)
            if created:
                fresh = identity
        else:
            response = await call_next(request)
        if fresh:
            response.set_cookie(
                COOKIE, fresh, secure=True, httponly=True, samesite="lax", max_age=SESSION_SECONDS
            )

        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        )
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        return JSONResponse(
            {
                "detail": "Check the selected task fields. "
                + "; ".join(e["msg"] for e in exc.errors())
            },
            status_code=422,
        )

    @app.exception_handler(Conflict)
    async def conflict(request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.exception_handler(IntegrityFailure)
    async def integrity(request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=503)

    @app.exception_handler(sqlite3.Error)
    async def storage(request, exc):
        return JSONResponse(
            {
                "detail": "Storage is unavailable. Keep your draft and retry the same operation; no success is claimed until commit."
            },
            status_code=503,
        )

    @app.exception_handler(KeyError)
    async def unknown(request, exc):
        return JSONResponse({"detail": "The saved record was not found."}, status_code=404)

    @app.exception_handler(ValueError)
    async def invalid(request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.get("/healthz")
    def health():
        return {"status": "ready"}

    @app.get("/api/catalog", response_model=Catalog)
    def catalog():
        return {
            "reference_date": AS_OF,
            "dataset_fingerprint": service.dataset_fingerprint,
            "entities": ENTITIES,
            "synthetic": True,
            "application_version": "1.0",
            "public_demo": public,
        }

    @app.post("/api/chat", response_model=ChatResponse)
    async def ask_qwen(body: ChatRequest, request: Request):
        if public and (body.workspace == "published" or body.published is not None):
            raise HTTPException(404, "Published data is available locally only.")
        assistant = sessions.chat(current.get()[2]) if sessions else chat
        return await assistant.respond(body, workspace(), published, maps(), request)

    @app.get("/api/published/catalog")
    def published_catalog():
        bundle = published.require()
        return {
            "sources": published.manifest,
            "entities": bundle["entities"],
            "vendors": sorted(bundle["shipment"].vendor.dropna().unique()),
        }

    @app.get("/api/published/forecast", response_model=PublishedForecast)
    def published_forecast(
        store: str = Query(min_length=1, max_length=30),
        product: str = Query(min_length=1, max_length=30),
    ):
        return published.forecast(store, product)

    @app.get("/api/published/coverage", response_model=PublishedCoverage)
    def published_coverage(
        store: str = Query(min_length=1, max_length=30),
        product: str = Query(min_length=1, max_length=30),
        increase: float = Query(default=0, ge=0, le=200),
    ):
        return published.coverage(store, product, increase)

    @app.get("/api/published/lateness", response_model=PublishedLateness)
    def published_lateness(vendor: str | None = Query(default=None, max_length=180)):
        return published.lateness(vendor)

    @app.get("/api/published/shipment-score", response_model=PublishedScore)
    def published_shipment_score(record_id: int = Query(gt=0)):
        return published.shipment_score(record_id)

    @app.get("/api/imported-maps")
    def list_maps():
        return maps().list()

    @app.post("/api/imported-maps/preview")
    def preview_map(upload: Upload):
        result = preview(upload)
        result.pop("records", None)
        if result.get("digest"):
            result["chat_preview_id"] = (
                sessions.chat(current.get()[2]) if sessions else chat
            ).preview_receipt(result)
        return result

    @app.post("/api/imported-maps/confirm")
    def save_map(upload: Confirm):
        return maps().save(upload)

    @app.get("/api/imported-maps/{identity}/seed")
    def imported_seed(identity: str):
        return maps().get(identity)["graph"]

    @app.get("/api/imported-maps/{identity}/search")
    def imported_search(identity: str, q: str = Query(min_length=1, max_length=60)):
        return [
            node
            for node in maps().get(identity)["graph"]["nodes"]
            if q.casefold() in (node["id"] + " " + node["label"]).casefold()
        ][:30]

    @app.get("/api/imported-maps/{identity}/record/{kind}/{key}")
    def imported_record(identity: str, kind: str, key: str):
        source = maps().get(identity)
        record = source["records"].get(key if kind == "relationship" else f"{kind}:{key}")
        if record is None:
            raise KeyError("Imported source record unavailable.")
        if "rows" in record:
            record = {
                "source_rows": ", ".join(str(row["source_row"]) for row in record["rows"]),
                **{key: value for key, value in record["rows"][0].items() if key != "source_row"},
            }
        else:
            record = {**record, "source_rows": ", ".join(map(str, record["source_rows"]))}
        return {
            "status": "valid",
            "record": {**record, "file": source["filename"], "worksheet": source["worksheet"]},
        }

    @app.get("/api/map/seed")
    def map_seed():
        return supply_map.seed(database)

    @app.get("/api/map/search")
    def map_search(q: str = Query(min_length=1, max_length=60)):
        return supply_map.search(database, q)

    @app.get("/api/map/expand/{kind}/{identity}")
    def map_expand(kind: str, identity: str):
        return supply_map.expand(database, kind, identity)

    @app.get("/api/map/record/{kind}/{identity}")
    def map_record(kind: str, identity: str):
        return supply_map.record(database, kind, identity)

    @app.post("/api/analyses", response_model=Analysis)
    def analyze(task: Task):
        return workspace().analyze(task)

    @app.get("/api/analyses/{analysis_id}", response_model=Analysis)
    def analysis(analysis_id: str):
        return workspace().store.analysis(analysis_id)

    @app.get("/api/evidence/{evidence_id}", response_model=Evidence)
    def evidence(
        evidence_id: str,
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=25, ge=1, le=100),
    ):
        return workspace().store.evidence(evidence_id, offset, limit)

    @app.get("/api/evidence/{evidence_id}/targets/{target_id}", response_model=SourcePage)
    def source_records(
        evidence_id: str,
        target_id: str,
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=25, ge=1, le=100),
        kind: Literal["shipment", "supplier", "supplier_event", "inventory", "demand"]
        | None = None,
    ):
        return workspace().store.source_records(evidence_id, target_id, offset, limit, kind)

    @app.get("/api/proposals/{action_id}", response_model=Action)
    def action(action_id: str):
        return workspace().store.action(action_id)

    @app.post("/api/proposals", response_model=Action)
    def propose(request: ProposalRequest):
        return workspace().store.propose(**request.model_dump())

    @app.post("/api/proposals/{action_id}/decisions", response_model=Action)
    def decide(action_id: str, request: DecisionRequest):
        return workspace().store.decide(action_id=action_id, **request.model_dump())

    @app.get("/api/history", response_model=History)
    def history():
        return workspace().store.history_snapshot()

    @app.get("/api/legacy/{identity}", response_model=list[dict[str, JsonValue]])
    def legacy(identity: str):
        return workspace().store.legacy(identity)

    if static_dir and Path(static_dir).is_dir():
        app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="workspace")
    return app
