"""Validierungsdienst auf Basis von ``avefi_validate``.

Der Dienst gibt den Bericht des Pakets unveraendert weiter. Geprueft wird
mit demselben Validator und denselben Regeln wie ``avefi-validate``; der
Importer baut keine zweite Wahrheit nach.

Der Vertrag ist das JSON-Dokument aus :class:`avefi_validate.Report`.
``report.version`` sagt, welche Fassung des Vertrags gilt. Aenderungen an
Wortlauten sind keine Vertragsaenderung; Codes, Pointer und die Schluessel
von ``params`` sind es.

Neben dem Vertrag traegt der Dienst je ``schema.violation`` ein Feld
``display``. Es enthaelt nur die Angaben, die fuer den deutschen oder
englischen Satz fehlen und die sich aus dem Dokument ablesen lassen
(``kind``, ``field``, ``missing``, ``value`` …). ``params`` bleibt dabei
unangetastet.
"""

from __future__ import annotations

import json
import os
import pathlib
import subprocess
import tempfile
from typing import Any

from fastapi import FastAPI, HTTPException, Request

from avefi_validate import (
    DEFAULT_LIMITS,
    PLACEHOLDER_ISSUER_ID,
    REPORT_CONTRACT_VERSION,
    Limits,
    Report,
    check_bytes,
    get_schema_validator,
    load_schema,
    schema_fingerprint,
)

app = FastAPI(title="avefi-validate report service", version=REPORT_CONTRACT_VERSION)

#: Obergrenze fuer den Request-Koerper. Der Dienst haelt die ganze Lieferung
#: im Speicher; ohne Grenze koennte ein einzelner Aufruf den Prozess toeten.
DEFAULT_MAX_REPORT_BYTES = 256 * 1024 * 1024

#: Sentinel fuer einen Pointer, der im Dokument nicht aufloest.
_MISSING = object()

_SCHEMA: dict[str, Any] | None = None


def _env_int(name: str, default: int | None = None) -> int | None:
    value = os.environ.get(name)
    if value is None or value.strip() == "":
        return default
    try:
        return int(value)
    except ValueError:
        return default


def max_report_bytes() -> int:
    """Return the body limit, configurable for unusually large deliveries."""
    return _env_int("MAX_REPORT_BYTES", DEFAULT_MAX_REPORT_BYTES) or DEFAULT_MAX_REPORT_BYTES


def reject_oversize(raw: bytes) -> None:
    """Raise 413 instead of buffering an unbounded body."""
    limit = max_report_bytes()
    if len(raw) > limit:
        raise HTTPException(
            status_code=413,
            detail=f"report body is {len(raw)} bytes; the limit is {limit}",
        )


async def _read_report(request: Request) -> bytes:
    """Read the body and stop as soon as it exceeds the configured limit.

    ``request.body()`` would buffer whatever the client sends before the size
    check can run. Reading the stream keeps the process within the limit even
    for a chunked request without ``Content-Length``.
    """
    limit = max_report_bytes()
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > limit:
                raise HTTPException(
                    status_code=413,
                    detail=f"report body is {declared} bytes; the limit is {limit}",
                )
        except ValueError:
            pass

    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > limit:
            raise HTTPException(
                status_code=413,
                detail=f"report body exceeds the limit of {limit} bytes",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _limits(line_limit: int | None, text_limit: int | None) -> Limits:
    """Build the field limits from the request, then the environment."""
    line = line_limit
    if line is None:
        line = _env_int("VALIDATE_LINE_LIMIT", _env_int("EFI_CONV_LINE_LIMIT", DEFAULT_LIMITS.line_limit))
    text = text_limit
    if text is None:
        text = _env_int("VALIDATE_TEXT_LIMIT", _env_int("EFI_CONV_TEXT_LIMIT", DEFAULT_LIMITS.text_limit))
    return Limits(line_limit=line or DEFAULT_LIMITS.line_limit, text_limit=text or DEFAULT_LIMITS.text_limit)


def _placeholder(value: str) -> str | None:
    """Mirror ``efi-conv check``: reject the placeholder issuer by default."""
    if value == "reject":
        return PLACEHOLDER_ISSUER_ID
    if value == "accept":
        return None
    raise HTTPException(status_code=400, detail="placeholder_issuer must be 'reject' or 'accept'.")


def _schema() -> dict[str, Any]:
    """Load the packaged schema once; display derivation reads it per finding."""
    global _SCHEMA
    if _SCHEMA is None:
        _SCHEMA = load_schema()
    return _SCHEMA


# ---------------------------------------------------------------------------
# Presentation facts for schema.violation
# ---------------------------------------------------------------------------

def _pointer_parts(pointer: object) -> list[str]:
    """Turn an RFC 6901 pointer into path segments."""
    if not isinstance(pointer, str) or pointer == "":
        return []
    return [
        part.replace("~1", "/").replace("~0", "~")
        for part in pointer.lstrip("/").split("/")
    ]


def _path_text(pointer: object) -> str:
    """Readable field path, with numeric segments kept (``has_event.0.has_date``)."""
    return ".".join(_pointer_parts(pointer))


def _resolve(document: object, parts: list[str]) -> object:
    """Return the value at ``parts`` or ``_MISSING``."""
    node = document
    for part in parts:
        if isinstance(node, list):
            try:
                node = node[int(part)]
            except (ValueError, IndexError):
                return _MISSING
        elif isinstance(node, dict):
            if part not in node:
                return _MISSING
            node = node[part]
        else:
            return _MISSING
    return node


def _short(value: object, limit: int = 120) -> str:
    """Render a value for a sentence without dumping a whole record."""
    if value is _MISSING or value is None:
        return ""
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _list_text(values: object, limit: int = 8) -> str:
    """Render a list for a sentence, shortened like the old service did."""
    if not isinstance(values, (list, tuple)):
        return _short(values, 60)
    shown = [str(value) for value in values[:limit]]
    rest = len(values) - len(shown)
    return ", ".join(shown) + (f" … (+{rest})" if rest > 0 else "")


def _class_name(category: object) -> str | None:
    """Return the class name from ``avefi:WorkVariant`` or a URI category."""
    if not isinstance(category, str) or category == "":
        return None
    tail = category.rstrip("/").rsplit("/", 1)[-1]
    name = tail.rsplit(":", 1)[-1]
    return name or None


def _document_label(record: dict[str, Any]) -> str | None:
    """Reproduce ``avefi_validate.record_label`` for a plain dictionary."""
    name = _class_name(record.get("category"))
    if name is None:
        return None
    identifiers = record.get("has_identifier")
    if isinstance(identifiers, list):
        for identifier in identifiers:
            if isinstance(identifier, dict):
                value = identifier.get("id")
                if isinstance(value, str) and value:
                    return f"{name}.{value}"
    return name


def _records_by_label(raw: bytes) -> dict[str, list[dict[str, Any]]]:
    """Index the raw document by record label, for display facts only."""
    try:
        document = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}
    items = document if isinstance(document, list) else [document]
    index: dict[str, list[dict[str, Any]]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        label = _document_label(item)
        if label is not None:
            index.setdefault(label, []).append(item)
    return index


def _deref(node: object) -> object:
    """Resolve a local ``$ref`` so property names can be read from the schema."""
    seen = 0
    while isinstance(node, dict) and isinstance(node.get("$ref"), str):
        ref = str(node["$ref"])
        if not ref.startswith("#/"):
            return node
        target: object = _schema()
        for part in ref[2:].split("/"):
            part = part.replace("~1", "/").replace("~0", "~")
            if not isinstance(target, dict) or part not in target:
                return node
            target = target[part]
        node = target
        seen += 1
        if seen > 20:
            return node
    return node


def _select_branch(node: object, value: object) -> object:
    """Choose the ``anyOf`` branch whose ``category`` matches the value.

    Nested structures such as events and identifiers are unions in the schema.
    Without this step a pointer would land on the union wrapper, whose
    ``properties`` are empty, and every field would look unknown.
    """
    if not isinstance(node, dict) or not isinstance(value, dict):
        return node
    candidates = node.get("anyOf")
    if not isinstance(candidates, list):
        return node
    category = value.get("category")
    if not isinstance(category, str):
        return node
    for candidate in candidates:
        branch = _deref(candidate)
        if not isinstance(branch, dict):
            continue
        properties = branch.get("properties")
        marker = properties.get("category") if isinstance(properties, dict) else None
        allowed = marker.get("enum") if isinstance(marker, dict) else None
        if isinstance(allowed, list) and category in allowed:
            return branch
    return node


def _schema_at(schema: object, document: object, parts: list[str]) -> object:
    """Follow a pointer through document and schema at the same time."""
    node = _deref(schema)
    value = document
    for part in parts:
        resolved = _select_branch(_deref(node), value)
        if isinstance(value, list):
            try:
                value = value[int(part)]
            except (ValueError, IndexError):
                return None
            node = resolved.get("items", {}) if isinstance(resolved, dict) else {}
        elif isinstance(value, dict):
            value = value.get(part)
            node = resolved.get("properties", {}).get(part, {}) if isinstance(resolved, dict) else {}
        else:
            return None
    return _select_branch(_deref(node), value)


def _record_schema(record: dict[str, Any]) -> object:
    """Pick the schema branch for the record's category.

    The packaged schema is an ``anyOf`` over ``Item``, ``Manifestation`` and
    ``WorkVariant``; its root has no ``properties``. Reading a pointer against
    the root would therefore claim every field is unknown. The category names
    the branch, matching how ``avefi_validate`` checks a single record.
    """
    root = _schema()
    name = _class_name(record.get("category"))
    definitions = root.get("$defs")
    if name is not None and isinstance(definitions, dict) and name in definitions:
        return _deref(definitions[name])
    return root


def _schema_display(
    diagnostic: dict[str, Any],
    records: dict[str, list[dict[str, Any]]],
) -> dict[str, Any] | None:
    """Derive the presentation facts the prose needs for a schema violation."""
    if diagnostic.get("code") != "schema.violation":
        return None
    params = diagnostic.get("params") or {}
    keyword = str(params.get("keyword") or "")
    pointer = diagnostic.get("pointer")
    parts = _pointer_parts(pointer)
    display: dict[str, Any] = {
        "kind": keyword,
        "field": _path_text(pointer),
    }

    label = diagnostic.get("record")
    candidates = records.get(str(label), []) if label is not None else []
    record = candidates[0] if candidates else None
    value = _resolve(record, parts) if record is not None else _MISSING
    expected = params.get("expected")

    if keyword == "required":
        if isinstance(value, dict) and isinstance(expected, (list, tuple)):
            missing = [str(key) for key in expected if key not in value]
            display["missing"] = ", ".join(missing)
    elif keyword == "additionalProperties":
        schema_at = _schema_at(_record_schema(record), record, parts) if record is not None else None
        known = set((schema_at or {}).get("properties", {}) or {}) if isinstance(schema_at, dict) else set()
        if isinstance(value, dict):
            display["extra"] = ", ".join(sorted(key for key in value if key not in known))
    elif keyword == "enum":
        display["value"] = _short(value)
        display["allowed"] = _list_text(expected)
    elif keyword == "const":
        display["value"] = _short(value)
        display["expected"] = _short(expected)
    elif keyword == "type":
        display["value"] = _short(value)
        display["expected"] = _list_text(expected)
    elif keyword in ("pattern", "format"):
        display["value"] = _short(value)
        display["expected"] = _short(expected)
    elif keyword in ("minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum"):
        display["value"] = _short(value)
        display["limit"] = expected
    elif value is not _MISSING:
        display["value"] = _short(value)

    return display


def _attach_display(data: dict[str, Any], raw: bytes) -> dict[str, Any]:
    """Add ``display`` next to the contract diagnostics, never inside params."""
    records = _records_by_label(raw)
    for file_report in data.get("files", []):
        for diagnostic in file_report.get("diagnostics", []):
            display = _schema_display(diagnostic, records)
            if display is not None:
                diagnostic["display"] = display
    return data


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

def report_from_bytes(
    raw: bytes,
    *,
    placeholder_issuer: str = "reject",
    line_limit: int | None = None,
    text_limit: int | None = None,
    name: str = "avefi.v1.json",
) -> dict[str, Any]:
    """Validate one JSON document and return the contract's report envelope."""
    validator = get_schema_validator()
    schema = schema_fingerprint()
    outcome = check_bytes(
        raw,
        name=name,
        schema_validator=validator,
        placeholder_issuer_id=_placeholder(placeholder_issuer),
        limits=_limits(line_limit, text_limit),
    )
    if outcome.report is None:  # pragma: no cover - check_bytes always sets it
        raise RuntimeError("check_bytes returned no report")
    report = Report(
        package=schema.get("package"),
        schema=schema,
        files=[outcome.report],
    )
    return _attach_display(report.to_dict(), raw)


def cli_report(
    raw: bytes,
    *,
    placeholder_issuer: str = "reject",
    line_limit: int | None = None,
    text_limit: int | None = None,
) -> dict[str, Any]:
    """Run the real ``avefi-validate`` command on a temporary file."""
    limits = _limits(line_limit, text_limit)
    placeholder = _placeholder(placeholder_issuer)
    with tempfile.NamedTemporaryFile("wb", suffix=".json", delete=False) as fh:
        fh.write(raw)
        path = pathlib.Path(fh.name)
    try:
        command = [
            "avefi-validate",
            "--format",
            "json",
            "--limit",
            str(limits.line_limit),
            "--text-limit",
            str(limits.text_limit),
        ]
        if placeholder is not None:
            command.extend(["--placeholder-issuer-id", placeholder])
        command.append(str(path))
        process = subprocess.run(command, capture_output=True, text=True, timeout=300)
        return {
            "ok": process.returncode == 0,
            "exitCode": process.returncode,
            "stdout": process.stdout[-8000:],
            "stderr": process.stderr[-8000:],
            "reportContract": REPORT_CONTRACT_VERSION,
            "schema": schema_fingerprint(),
        }
    except FileNotFoundError:
        raise HTTPException(status_code=503, detail="avefi-validate is not installed") from None
    finally:
        path.unlink(missing_ok=True)


@app.get("/health")
def health() -> dict[str, Any]:
    """Report the contract version, the schema fingerprint and the engine."""
    validator = get_schema_validator()
    return {
        "ok": True,
        "reportContract": REPORT_CONTRACT_VERSION,
        "schema": schema_fingerprint(),
        "engine": validator.engine,
    }


@app.post("/report")
async def report(
    request: Request,
    placeholder_issuer: str = "reject",
    line_limit: int | None = None,
    text_limit: int | None = None,
) -> dict[str, Any]:
    """Validate the posted JSON document as one whole delivery."""
    raw = await _read_report(request)
    return report_from_bytes(
        raw,
        placeholder_issuer=placeholder_issuer,
        line_limit=line_limit,
        text_limit=text_limit,
    )


@app.post("/check-cli")
async def check_cli(
    request: Request,
    placeholder_issuer: str = "reject",
    line_limit: int | None = None,
    text_limit: int | None = None,
) -> dict[str, Any]:
    """Run the real command line; this is the acceptance proof."""
    raw = await _read_report(request)
    return cli_report(
        raw,
        placeholder_issuer=placeholder_issuer,
        line_limit=line_limit,
        text_limit=text_limit,
    )
