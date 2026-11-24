FROM python:3.12-slim
WORKDIR /app
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /uvx /bin/
COPY pyproject.toml uv.lock ./
COPY packages/contracts /app/packages/contracts
COPY services/sold-history-collector /app/services/sold-history-collector
COPY services/business-api/pyproject.toml /app/services/business-api/pyproject.toml
ENV UV_PROJECT_ENVIRONMENT=/opt/venv
RUN uv sync --frozen --no-dev --package hunt-sold-history-collector
ENV PATH="/opt/venv/bin:$PATH"
ENV HUNT_COLLECTOR_STORAGE_DIR=/var/lib/hunt/private
CMD ["uvicorn", "hunt_collector.app:app", "--host", "0.0.0.0", "--port", "8001"]
