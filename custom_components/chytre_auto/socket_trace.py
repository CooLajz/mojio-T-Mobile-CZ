"""Soukromý, velikostně omezený záznam zpráv Mojio pro jeden účet."""

import asyncio
from datetime import UTC, datetime, timedelta
import json
import logging
import os
from pathlib import Path
import re

from aiohttp import web
from homeassistant.components.http import KEY_HASS, HomeAssistantView, require_admin
from homeassistant.components.http.auth import async_sign_path

CONF_SOCKET_TRACE = "socket_trace"
SEGMENT_SIZE = 4 * 1024 * 1024
QUEUE_SIZE = 1024 * 1024
MAX_FRAME_SIZE = 256 * 1024
FLUSH_INTERVAL = 5
DOWNLOAD_PATH = "/api/chytre_auto/websocket_trace/{entry_id}"

_LOGGER = logging.getLogger(__name__)
_SECRET_KEYS = re.compile(r"password|passwd|secret|token|apikey|authorization|cookie|credential")
_SECRET_TEXT = re.compile(
    r"\b(?:Bearer|Basic)\s+\S+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*", re.I
)
_SECRET_QUERY = re.compile(
    r"([?&](?:access_token|refresh_token|token|api[_-]?key|password|signature|authSig)=)[^&#\s]*",
    re.I,
)


def _secret_key(key):
    normalized = re.sub(r"[^a-z0-9]", "", key.lower())
    return normalized in {"auth", "authsig", "sessionid", "username"} or _SECRET_KEYS.search(normalized)


def _redact(value):
    if isinstance(value, dict):
        return {
            key: "**REDACTED**" if _secret_key(key) else _redact(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_redact(item) for item in value]
    if isinstance(value, str):
        return _SECRET_QUERY.sub(r"\1**REDACTED**", _SECRET_TEXT.sub("**REDACTED**", value))
    return value


def _event(kind, **fields):
    return {"received_at": datetime.now(UTC).isoformat(timespec="milliseconds"), "type": kind, **fields}


def _json_line(record):
    return (json.dumps(record, separators=(",", ":"), allow_nan=False) + "\n").encode()


def _encode(record, raw):
    if raw is not None:
        try:
            return _json_line({**record, "payload": _redact(json.loads(raw))})
        except (ValueError, RecursionError):
            # Neznámý formát může obsahovat např. chybu autentizace v prostém textu.
            return _json_line({**record, "omitted": "invalid_json"})
    return _json_line(record)


def _private_open(path, flags):
    return os.open(path, flags, 0o600)


class SocketTrace:
    """Zápis po dávkách s rotací dvou souborů mimo smyčku Home Assistantu."""

    def __init__(self, hass, entry_id):
        self.hass = hass
        self.path = Path(hass.config.path(".storage", f"chytre_auto.websocket.{entry_id}.jsonl"))
        self.previous = self.path.with_suffix(".1.jsonl")
        self.enabled = False
        self._timer = None
        self._pending = []
        self._pending_bytes = 0
        self._dropped = 0
        self._write_failed = False
        self._lock = asyncio.Lock()

    def configure(self, enabled, connected=False):
        if enabled == self.enabled:
            return
        if enabled:
            self.enabled = True
            self.record("capture_started", connected=connected)
        else:
            self.record("capture_stopped", connected=connected)
            self.enabled = False

    def record(self, kind, raw=None, **fields):
        if not self.enabled:
            return
        size = len(raw) if raw is not None else 0
        if isinstance(raw, str) and size <= MAX_FRAME_SIZE:
            size = len(raw.encode())
        if size > MAX_FRAME_SIZE:
            fields = {**fields, "omitted": "frame_limit", "length": len(raw)}
            raw, size = None, 0
        size += 256
        if self._pending_bytes + size > QUEUE_SIZE:
            self._dropped += 1
            return
        self._pending.append((_event(kind, **fields), raw))
        self._pending_bytes += size
        if self._timer is None:
            self._timer = self.hass.loop.call_later(FLUSH_INTERVAL, self._schedule_flush)

    def _schedule_flush(self):
        self._timer = None
        self.hass.async_create_task(self._flush(), "Zápis diagnostiky WebSocketu Mojio")

    async def _flush(self):
        async with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            if not self._pending:
                return
            batch, self._pending = self._pending, []
            self._pending_bytes = 0
            dropped, self._dropped = self._dropped, 0
            try:
                await self.hass.async_add_executor_job(self._append, batch, dropped)
            except OSError:
                self._dropped += dropped + len(batch)
                if not self._write_failed:
                    _LOGGER.warning("Záznam WebSocketu Mojio se nepodařilo uložit.")
                self._write_failed = True
            else:
                self._write_failed = False

    async def async_flush(self):
        if self._pending or self._lock.locked():
            task = self.hass.async_create_task(self._flush(), "Dokončení zápisu WebSocketu Mojio")
            await asyncio.shield(task)

    async def async_close(self, _event=None):
        self.configure(False)
        await self.async_flush()

    def _append(self, batch, dropped):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        written = self._repair_tail()
        if dropped:
            batch = [(_event("dropped_messages", count=dropped), None), *batch]
        buffer = bytearray()
        for record, raw in batch:
            line = _encode(record, raw)
            if written + len(buffer) + len(line) > SEGMENT_SIZE:
                if buffer:
                    self._write(buffer)
                self.path.replace(self.previous)
                written = 0
                buffer = bytearray(_json_line(_event("log_rotated", received_at=record["received_at"])))
            buffer.extend(line)
        if buffer:
            self._write(buffer)

    def _write(self, buffer):
        with open(self.path, "ab", opener=_private_open) as stream:
            stream.write(buffer)

    def _repair_tail(self):
        try:
            with self.path.open("rb+") as stream:
                written = stream.seek(0, os.SEEK_END)
                if written:
                    stream.seek(-1, os.SEEK_END)
                    if stream.read(1) != b"\n":
                        stream.seek(0)
                        written = stream.read(SEGMENT_SIZE).rfind(b"\n") + 1
                        stream.truncate(written)
                return written
        except FileNotFoundError:
            return 0

    def _read(self):
        chunks = []
        for path in (self.previous, self.path):
            try:
                with path.open("rb") as stream:
                    data = stream.read(SEGMENT_SIZE)
            except FileNotFoundError:
                continue
            # Po náhlém zastavení může poslední řádek končit uprostřed zprávy.
            chunks.append(data[: data.rfind(b"\n") + 1])
        return b"".join(chunks)

    async def async_export(self):
        await self.async_flush()
        async with self._lock:
            data = await self.hass.async_add_executor_job(self._read)
            if self._dropped:
                data += _json_line(_event("dropped_messages", count=self._dropped))
            return data

    def remove(self):
        for path in (self.path, self.previous):
            path.unlink(missing_ok=True)


def download_path(hass, entry_id):
    """Krátkodobý odkaz využije přihlášení správce, který otevřel nastavení."""
    return async_sign_path(hass, DOWNLOAD_PATH.format(entry_id=entry_id), timedelta(minutes=5))


class SocketTraceDownload(HomeAssistantView):
    """Soukromý export, který může obsahovat pozici a trasu vozidel."""

    url = DOWNLOAD_PATH
    name = "api:chytre_auto:websocket_trace"

    @require_admin
    async def get(self, request, entry_id):
        entry = request.app[KEY_HASS].config_entries.async_get_entry(entry_id)
        if entry is None or entry.domain != "chytre_auto" or not hasattr(entry, "runtime_data"):
            raise web.HTTPNotFound
        try:
            data = await entry.runtime_data.socket_trace.async_export()
        except OSError:
            raise web.HTTPServiceUnavailable from None
        return web.Response(
            body=data,
            content_type="application/x-ndjson",
            headers={
                "Content-Disposition": 'attachment; filename="chytre-auto-websocket.jsonl"',
                "Cache-Control": "no-store",
            },
        )
