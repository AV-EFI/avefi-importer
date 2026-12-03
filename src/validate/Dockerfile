# Pruefdienst auf Basis von avefi-validate.
#
# Der Dienst baut die Pruefung nicht nach: Er benutzt dasselbe Paket und
# denselben Validator wie `avefi-validate`. Die Node-Anwendung fragt ihn ueber
# HTTP und liest den Bericht nach Vertrag 1.1.
#
# Abhaengigkeiten stehen in pyproject.toml, festgeschrieben in uv.lock. Der
# Lockfile haelt den Commit von av-efi-schema fest; ein Bau mit veraenderter
# Sperre scheitert (--locked), statt still Neues zu ziehen.

FROM python:3.15-slim AS build

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

# git wird nur fuer die VCS-Abhaengigkeit gebraucht und bleibt im Builder.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir uv==0.13.7

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project

COPY service.py test_service.py ./

# Schemapruefung und Vertrag muessen ohne Netz ladbar sein. Der Aufruf nennt
# zugleich Paketversion und Engine, damit ein Bau mit falschem Extra auffaellt.
RUN .venv/bin/python -c "from avefi_validate import REPORT_CONTRACT_VERSION, get_schema_validator, schema_fingerprint; print(REPORT_CONTRACT_VERSION, schema_fingerprint()['package'], get_schema_validator().engine)"

FROM python:3.15-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/app/.venv/bin:$PATH"

WORKDIR /app
COPY --from=build /app/.venv /app/.venv
COPY --from=build /app/service.py /app/test_service.py /app/

EXPOSE 8000
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8000"]
