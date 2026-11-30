"""Generate only the synthetic fixture and its forecasts in a clean build directory."""

import hashlib
import json
import sys
from pathlib import Path

import duckdb

from sentinel.application import fixture_forecasts
from sentinel.data.build_duckdb import build_database


def main():
    directory = Path(sys.argv[1])
    directory.mkdir(parents=True, exist_ok=False)
    database = directory / "analytics.duckdb"
    build_database(database)
    with duckdb.connect(str(database), read_only=True) as con:
        forecasts = fixture_forecasts(con)
    (directory / "forecasts.json").write_text(
        json.dumps(
            {
                "dataset_fingerprint": hashlib.sha256(database.read_bytes()).hexdigest(),
                "forecasts": list(forecasts.items()),
            },
            allow_nan=False,
        )
    )


if __name__ == "__main__":
    main()
