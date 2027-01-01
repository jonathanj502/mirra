FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libsndfile1 libgomp1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/mirra
# The lockfile pins the CPU-only PyTorch index on Linux.
RUN pip install uv==0.11.3
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project --no-cache
ENV PATH="/srv/mirra/.venv/bin:${PATH}"
RUN python -c "from silero_vad import load_silero_vad; load_silero_vad()"
COPY app ./app
# Keep the application and its environment owned by root. Only the spool
# needs to be writable under /srv/mirra.
RUN useradd --create-home --uid 10001 mirra && mkdir -p /srv/mirra/.recordings && chown mirra:mirra /srv/mirra/.recordings
ENV RECORDING_STORAGE_DIR=/srv/mirra/.recordings
VOLUME ["/srv/mirra/.recordings"]
USER mirra
EXPOSE 8000
# One worker protects the stateful VAD model and the launch request limits.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--limit-concurrency", "16", "--timeout-keep-alive", "5", "--no-access-log"]
