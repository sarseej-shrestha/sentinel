FROM node:24-bookworm-slim AS frontend
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/src/ src/
RUN npm run build

FROM python:3.14-slim-bookworm AS backend
WORKDIR /app
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 PYTHONUNBUFFERED=1
COPY requirements-lock.txt requirements.txt pyproject.toml ./
COPY src/ src/
COPY scripts/build_demo_fixture.py scripts/build_demo_fixture.py
RUN pip install --no-cache-dir -r requirements-lock.txt . \
    && python -m scripts.build_demo_fixture /app/fixture

FROM backend
COPY --from=frontend /build/frontend/dist /app/frontend/dist
RUN useradd -m sentinel && mkdir /app/demo-state && chown sentinel:sentinel /app/demo-state
USER sentinel
ENV PORT=10000 SENTINEL_DEMO_STATE=/app/demo-state
EXPOSE 10000
CMD ["python", "-m", "sentinel.web", "--public-demo", "--data-dir", "/app/fixture", "--static-dir", "/app/frontend/dist"]
