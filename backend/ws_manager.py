"""
ws_manager.py — WebSocket connection manager.

Maintains a set of active connections and provides broadcast and
per-client message delivery with graceful error handling.
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import WebSocket

logger = logging.getLogger("ws_manager")


class ConnectionManager:
    def __init__(self):
        self.active: list[WebSocket] = []
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self.active.append(ws)
        logger.info("WS connected. Total: %d", len(self.active))

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            if ws in self.active:
                self.active.remove(ws)
        logger.info("WS disconnected. Total: %d", len(self.active))

    async def send(self, ws: WebSocket, data: dict) -> bool:
        """Send to a single client. Returns False on error."""
        try:
            await ws.send_text(json.dumps(data))
            return True
        except Exception as e:
            logger.debug("WS send error: %s", e)
            await self.disconnect(ws)
            return False

    async def broadcast(self, data: dict) -> None:
        """Broadcast to all connected clients."""
        if not self.active:
            return
        msg = json.dumps(data)
        dead: list[WebSocket] = []
        async with self._lock:
            clients = list(self.active)
        for ws in clients:
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            await self.disconnect(ws)

    @property
    def count(self) -> int:
        return len(self.active)
