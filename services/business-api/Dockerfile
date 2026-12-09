FROM python:3.12-slim
WORKDIR /app
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /uvx /bin/
COPY pyproject.toml uv.lock ./
COPY packages/contracts /app/packages/contracts
COPY services/business-api /app/services/business-api
COPY services/sold-history-collector/pyproject.toml /app/services/sold-history-collector/pyproject.toml
ENV UV_PROJECT_ENVIRONMENT=/opt/venv
RUN uv sync --frozen --no-dev --package hunt-business-api
ENV PATH="/opt/venv/bin:$PATH"
CMD ["alembic", "-c", "/app/services/business-api/alembic.ini", "upgrade", "head"]
