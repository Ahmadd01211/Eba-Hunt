FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir uv==0.13.9
COPY pyproject.toml uv.lock ./
COPY packages/contracts /app/packages/contracts
COPY services/sold-history-collector /app/services/sold-history-collector
COPY services/business-api/pyproject.toml /app/services/business-api/pyproject.toml
ENV UV_PROJECT_ENVIRONMENT=/opt/venv
RUN uv sync --frozen --no-dev --package hunt-sold-history-collector
ENV PATH="/opt/venv/bin:$PATH"
CMD ["python", "-c", "import hunt_collector; print('Hunt collector package ready')"]
