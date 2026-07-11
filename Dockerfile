# ── Stage 1: Python dependency builder ──────────────────────────────────────
FROM python:3.12-slim AS python-deps

WORKDIR /deps

# Install build tools
RUN apt-get update && apt-get install -y --no-install-recommends gcc && \
    rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt .
RUN pip install --no-cache-dir --prefix=/install -r requirements.txt


# ── Stage 2: Runtime backend image ──────────────────────────────────────────
FROM python:3.12-slim AS backend

LABEL maintainer="nexus-slots"
LABEL description="Nexus Slots — RTP Engine Backend (FastAPI + WebSocket)"

WORKDIR /app

# Copy installed packages from builder
COPY --from=python-deps /install /usr/local

# Copy application code
COPY backend/ .

# Create log directory
RUN mkdir -p /app/logs

# Non-root user for security
RUN adduser --disabled-password --gecos '' appuser && chown -R appuser /app
USER appuser

EXPOSE 8000

# Uvicorn with single worker (optimizer is thread-based, not process-based)
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", \
     "--workers", "1", "--loop", "asyncio"]


# ── Stage 3: Frontend builder (copies static files) ──────────────────────────
FROM nginx:1.27-alpine AS frontend

LABEL description="Nexus Slots — Frontend (nginx)"

# Remove default nginx config
RUN rm /etc/nginx/conf.d/default.conf

# Copy nginx config
COPY nginx/nginx.conf /etc/nginx/conf.d/slot-machine.conf

# Copy frontend static files
COPY frontend/ /usr/share/nginx/html/

EXPOSE 80
