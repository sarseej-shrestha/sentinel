import base64

from fastapi.testclient import TestClient

from sentinel.api import create_app
from sentinel.data.build_duckdb import build_database
from sentinel.map_import import HEADERS

ORIGIN = "https://sentinel.example"
HEADERS_HTTP = {"Origin": ORIGIN, "X-Sentinel-Client": "workspace"}


def test_public_visitors_cannot_read_write_or_retrieve_each_others_records(tmp_path, monkeypatch):
    monkeypatch.setenv("SENTINEL_PUBLIC_ORIGIN", ORIGIN)
    db = build_database(tmp_path / "fixture.duckdb")
    app = create_app(db, tmp_path / "base.sqlite3", demo_dir=tmp_path / "public")
    with (
        TestClient(app, base_url=ORIGIN, headers=HEADERS_HTTP) as first,
        TestClient(app, base_url=ORIGIN, headers=HEADERS_HTTP) as second,
    ):
        assert first.get("/healthz").json() == {"status": "ready"}
        assert not first.cookies
        for client in (first, second):
            assert client.post("/api/analyses", json={}).status_code == 403
            catalog = client.get("/api/catalog")
            assert catalog.json()["public_demo"]
            cookie = catalog.headers["set-cookie"]
            assert all(
                value in cookie for value in ("__Host-sentinel=", "Secure", "HttpOnly", "Path=/")
            )
        assert first.cookies != second.cookies
        assert first.get("/api/published/catalog").status_code == 404
        assert (
            first.post(
                "/api/chat", json={"message": "Use published data", "workspace": "published"}
            ).status_code
            == 404
        )
        analysis = first.post(
            "/api/analyses", json={"kind": "forecast", "product_id": "P1", "warehouse_id": "W3"}
        ).json()
        proposal = {
            "key": "demo",
            "analysis_id": analysis["analysis_id"],
            "recommendation_id": analysis["recommendations"][0]["id"],
            "reviewer": "Visitor",
            "text": "Private test note",
        }
        action = first.post("/api/proposals", json=proposal).json()
        for url in (
            f"/api/analyses/{analysis['analysis_id']}",
            f"/api/evidence/{analysis['evidence_id']}",
            f"/api/proposals/{action['id']}",
        ):
            assert first.get(url).status_code == 200
            assert second.get(url).status_code == (503 if "/evidence/" in url else 404)
        assert "Private test note" in first.get("/api/history").text
        assert "Private test note" not in second.get("/api/history").text
        assert second.post("/api/proposals", json=proposal).status_code == 404
        decision = {
            "key": "approve",
            "decision": "approve",
            "reviewer": "Visitor",
            "expected_revision": 1,
        }
        assert (
            second.post(f"/api/proposals/{action['id']}/decisions", json=decision).status_code
            == 404
        )
        assert (
            second.post(
                "/api/chat",
                json={
                    "message": "Show evidence",
                    "analysis_id": analysis["analysis_id"],
                },
            ).status_code
            == 404
        )
        source = ",".join(HEADERS) + "\nsupplier,S01,supplies,warehouse,W01,Vendor,Private depot\n"
        upload = {"filename": "links.csv", "data": base64.b64encode(source.encode()).decode()}
        preview = first.post("/api/imported-maps/preview", json=upload).json()
        saved = first.post(
            "/api/imported-maps/confirm",
            json={**upload, "name": "Private map", "digest": preview["digest"]},
        ).json()
        assert second.get("/api/imported-maps").json() == []
        assert second.get(f"/api/imported-maps/{saved['id']}/seed").status_code == 404
        assert (
            second.post(
                "/api/chat",
                json={
                    "message": "Inspect the depot",
                    "workspace": "map",
                    "map_record": {"kind": "warehouse", "record_id": "W01", "map_id": saved["id"]},
                },
            ).status_code
            == 404
        )
        assert (
            first.post(
                "/api/analyses", headers={"Origin": "https://other.example"}, json={}
            ).status_code
            == 403
        )
        with TestClient(
            create_app(db, tmp_path / "base.sqlite3", demo_dir=tmp_path / "public"),
            base_url=ORIGIN,
            cookies=first.cookies,
        ) as restarted:
            assert restarted.get(f"/api/proposals/{action['id']}").status_code == 200
            assert restarted.get(f"/api/imported-maps/{saved['id']}/seed").status_code == 200


def test_public_inference_budget_counts_attempts_across_restart(tmp_path, monkeypatch):
    import pytest
    from fastapi import HTTPException

    from sentinel import demo

    now = 2_000_000_000
    monkeypatch.setattr(demo.time, "time", lambda: now)
    monkeypatch.setattr(demo, "CALL_LIMIT", 5)
    registry = demo.DemoSessions(tmp_path / "public", None)
    first, _ = registry.resolve(None, True)
    second, _ = registry.resolve(None, True)
    for _ in range(4):
        registry.reserve_call(first)
    with pytest.raises(HTTPException) as blocked:
        registry.reserve_call(first)
    assert blocked.value.status_code == 429
    assert blocked.value.headers == {"Retry-After": "60"}
    registry.reserve_call(second)
    restarted = demo.DemoSessions(tmp_path / "public", None)
    assert restarted.resolve(first, False) == (first, False)
    now += 61
    with pytest.raises(HTTPException) as global_limit:
        restarted.reserve_call(second)
    assert global_limit.value.status_code == 429
    now += 86400
    restarted.reserve_call(second)


def test_forecast_timeout_is_not_reported_as_missing_history(tmp_path):
    from sentinel.application import Application
    from sentinel.tasks import Task

    db = build_database(tmp_path / "fixture.duckdb")
    service = Application(db, tmp_path / "state.sqlite3", query_timeout=0)
    task = Task(kind="forecast", product_id="P1", warehouse_id="W3")
    result = service.analyze(task)
    assert result["state"] == "error"
    assert "deadline" in result["message"]
    assert result["forecast_context"] is None
