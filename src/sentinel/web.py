"""Launch the compiled local workspace with an isolated v1 demo and SQLite state."""

import argparse
import os
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=Path("data/processed/v1"))
    parser.add_argument("--port", type=int)
    parser.add_argument("--static-dir", type=Path)
    parser.add_argument("--public-demo", action="store_true")
    parser.add_argument(
        "--init",
        action="store_true",
        help="Create synthetic data only if absent; never replace a database",
    )
    parser.add_argument(
        "--import-legacy",
        type=Path,
        help="Read and preserve an existing DuckDB audit snapshot without modifying it",
    )
    args = parser.parse_args()
    from sentinel.api import create_app
    from sentinel.data.build_duckdb import build_database

    database = args.data_dir / "analytics.duckdb"
    if args.public_demo and (args.init or args.import_legacy):
        parser.error("Public mode requires a prebuilt synthetic fixture and fresh session state.")
    if args.init and not database.exists():
        build_database(database)
    static = args.static_dir or Path(__file__).resolve().parents[2] / "frontend/dist"
    if not static.is_dir():
        parser.error(
            "Build the frontend first: npm --prefix frontend ci && npm --prefix frontend run build"
        )
    if args.public_demo:
        demo = Path(os.environ["SENTINEL_DEMO_STATE"])
        if demo.resolve() == args.data_dir.resolve():
            parser.error("Public session storage must be separate from the fixture directory.")
        app = create_app(
            database,
            demo / "service.sqlite3",
            static,
            demo_dir=demo / "sessions",
            forecast_cache=args.data_dir / "forecasts.json",
        )
    else:
        app = create_app(database, args.data_dir / "state.sqlite3", static)
    if args.import_legacy:
        from sentinel.audit.logger import AuditLog

        identity = app.state.service.store.import_legacy(AuditLog(args.import_legacy).replay())
        print("Preserved legacy audit snapshot:", identity)
    import uvicorn

    uvicorn.run(
        app,
        host="0.0.0.0" if args.public_demo else "127.0.0.1",
        port=args.port or (int(os.getenv("PORT", "10000")) if args.public_demo else 8765),
        access_log=False,
        limit_concurrency=48 if args.public_demo else None,
    )


if __name__ == "__main__":
    main()
