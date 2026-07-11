"""
main.py — FastAPI application entry point.

Endpoints:
  GET  /                   → serve frontend index.html (if not using nginx)
  GET  /api/config         → game configuration
  POST /api/spin           → synchronous spin (fallback REST)
  POST /api/bet            → update bet amount
  GET  /api/session        → session statistics
  GET  /api/optimizer      → current optimizer state
  POST /api/optimizer/start → start background optimizer
  POST /api/optimizer/stop  → stop background optimizer
  WS   /ws                 → real-time spin + optimizer stream

WebSocket message types (server → client):
  {"type": "config",     ...}         on connect
  {"type": "spin_result", ...}        after each spin
  {"type": "reel_reveal", ...}        per-reel during animation
  {"type": "optimizer_update", ...}   every optimizer iteration
  {"type": "pong"}                    heartbeat reply

WebSocket message types (client → server):
  {"type": "spin",   "bet": 1.0}
  {"type": "set_bet", "bet": 2.0}
  {"type": "reset_locks"}
  {"type": "optimizer_start"}
  {"type": "optimizer_stop"}
  {"type": "ping"}
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from engine.reels import ReelSet
from engine.bonus_engine import BonusEngine
from engine.slot_machine import SlotMachine
from engine.optimizer import RTPOptimizer, OptimizerState
from ws_manager import ConnectionManager

logging.basicConfig(level=logging.INFO, format="%(levelname)s  %(name)s: %(message)s")
logger = logging.getLogger("main")

# ── Singletons ─────────────────────────────────────────────────────────────────
reel_set     = ReelSet()
bonus_engine = BonusEngine()
machine      = SlotMachine(total_bet=1.0)

# Shared reel_set / bonus_engine between SlotMachine and Optimizer
machine.reel_set     = reel_set
machine.bonus_engine = bonus_engine

manager  = ConnectionManager()
opt_lock = threading.Lock()

# Async loop reference (set on startup)
_loop: asyncio.AbstractEventLoop | None = None

optimizer: RTPOptimizer | None = None


def _make_optimizer() -> RTPOptimizer:
    """Create a fresh optimizer bound to the shared reel_set."""
    # Use /app/logs in Docker, fall back to local logs/ for development
    log_dir = Path("/app/logs") if Path("/app").exists() and Path("/app").is_dir() else Path("logs")
    log_dir.mkdir(parents=True, exist_ok=True)
    opt = RTPOptimizer(
        reel_set=reel_set,
        bonus_engine=bonus_engine,
        log_path=str(log_dir / "optimizer.jsonl"),
        on_update=_on_optimizer_update,
    )
    return opt


def _on_optimizer_update(state: OptimizerState) -> None:
    """Called from optimizer thread → schedule broadcast on the async loop."""
    if _loop is None or _loop.is_closed():
        return
    payload = {
        "type":         "optimizer_update",
        "iteration":    state.iteration,
        "rtp":          round(state.current_rtp, 6),
        "variance":     round(state.current_var, 4),
        "rtp_error":    round(state.rtp_error, 6),
        "stable_streak": state.stable_blocks,
        "converged":    state.converged,
        "phase":        state.phase,
        "elapsed_s":    round(state.elapsed_s, 1),
        "last_block":   state.last_block,
        # Include last 200 iterations for dashboard graph
        "history":      state.history[-200:],
    }
    asyncio.run_coroutine_threadsafe(manager.broadcast(payload), _loop)


# ── Lifespan ───────────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    global _loop, optimizer
    _loop     = asyncio.get_running_loop()
    optimizer = _make_optimizer()
    optimizer.start(daemon=True)          # start optimizer immediately
    logger.info("Background optimizer started")
    yield
    if optimizer:
        optimizer.stop()
    logger.info("Background optimizer stopped")


# ── App ────────────────────────────────────────────────────────────────────────
app = FastAPI(title="Slot Machine RTP Engine", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Resolve frontend directory: env var > Docker path > local sibling
import os as _os
_static_dir = Path(_os.environ.get("FRONTEND_DIR", "/app/frontend"))
if not _static_dir.exists():
    # Local dev: webapp/backend/../frontend
    _static_dir = Path(__file__).parent.parent / "frontend"
if _static_dir.exists():
    app.mount("/static", StaticFiles(directory=str(_static_dir)), name="static")
    logger.info("Frontend served from %s", _static_dir)


# ── REST endpoints ─────────────────────────────────────────────────────────────
@app.get("/api/config")
async def get_config():
    return JSONResponse(machine.game_config())


@app.post("/api/spin")
async def do_spin():
    result = machine.spin()
    return JSONResponse(result)


@app.post("/api/bet")
async def set_bet(body: dict):
    bet = float(body.get("bet", 1.0))
    machine.set_bet(bet)
    return {"total_bet": machine.total_bet}


@app.get("/api/session")
async def session():
    return JSONResponse(machine.session_stats())


@app.get("/api/optimizer")
async def optimizer_status():
    if optimizer is None:
        return {"phase": "not_initialized"}
    st = optimizer.get_state()
    return {
        "phase":        st.phase,
        "iteration":    st.iteration,
        "rtp":          round(st.current_rtp, 6),
        "variance":     round(st.current_var, 4),
        "stable_blocks": st.stable_blocks,
        "converged":    st.converged,
        "running":      optimizer.is_running(),
    }


@app.post("/api/optimizer/start")
async def start_optimizer():
    global optimizer
    if optimizer and optimizer.is_running():
        return {"status": "already_running"}
    if optimizer is None or not optimizer.is_running():
        optimizer = _make_optimizer()
        optimizer.start(daemon=True)
    return {"status": "started"}


@app.post("/api/optimizer/stop")
async def stop_optimizer():
    if optimizer:
        optimizer.stop()
    return {"status": "stopped"}


@app.get("/api/health")
async def health():
    return {"status": "ok", "ws_clients": manager.count}


# Serve frontend index.html at root
@app.get("/")
async def root():
    p = _static_dir / "index.html"
    if p.exists():
        return FileResponse(str(p))
    return JSONResponse({"status": "backend ok — frontend not mounted"})

@app.get("/{path:path}")
async def catch_all(path: str):
    """Serve frontend files or fall through for API paths."""
    candidate = _static_dir / path
    if candidate.exists() and candidate.is_file():
        return FileResponse(str(candidate))
    idx = _static_dir / "index.html"
    if idx.exists():
        return FileResponse(str(idx))
    raise HTTPException(404, "Not found")


# ── WebSocket endpoint ─────────────────────────────────────────────────────────
@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await manager.connect(ws)

    # Send initial config
    await manager.send(ws, {"type": "config", **machine.game_config()})

    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue

            msg_type = msg.get("type", "")

            # ── ping ──────────────────────────────────────────────────────
            if msg_type == "ping":
                await manager.send(ws, {"type": "pong"})

            # ── spin ──────────────────────────────────────────────────────
            elif msg_type == "spin":
                bet = float(msg.get("bet", machine.total_bet))
                machine.set_bet(bet)

                # Stream reel reveals with tiny delays (frontend animates)
                from engine.config import REEL_ROWS, LOCKED_REELS
                spin_result = machine.spin()

                # Send per-reel reveals
                for reel_idx, symbols in enumerate(spin_result["grid"]):
                    locked = reel_idx in spin_result["locked_reels"]
                    unlocked_now = reel_idx in spin_result["newly_unlocked"]
                    await manager.send(ws, {
                        "type":       "reel_reveal",
                        "reel_index": reel_idx,
                        "symbols":    symbols,
                        "locked":     locked,
                        "unlocked_now": unlocked_now,
                        "is_xways":   reel_idx in spin_result["xways_reels"],
                    })
                    await asyncio.sleep(0.08)   # stagger per reel

                # Send full result
                spin_result["type"] = "spin_result"
                await manager.send(ws, spin_result)

            # ── set_bet ───────────────────────────────────────────────────
            elif msg_type == "set_bet":
                machine.set_bet(float(msg.get("bet", 1.0)))
                await manager.send(ws, {"type": "bet_updated", "total_bet": machine.total_bet})

            # ── reset_locks ───────────────────────────────────────────────
            elif msg_type == "reset_locks":
                machine.reset_reel_locks()
                await manager.send(ws, {
                    "type": "locks_reset",
                    "locked_reels": machine._locked_reels,
                })

            # ── optimizer control ─────────────────────────────────────────
            elif msg_type == "optimizer_start":
                global optimizer
                if optimizer and not optimizer.is_running():
                    optimizer = _make_optimizer()
                    optimizer.start(daemon=True)
                await manager.send(ws, {"type": "optimizer_status", "status": "started"})

            elif msg_type == "optimizer_stop":
                if optimizer:
                    optimizer.stop()
                await manager.send(ws, {"type": "optimizer_status", "status": "stopped"})

            elif msg_type == "get_session":
                await manager.send(ws, {"type": "session", **machine.session_stats()})

    except WebSocketDisconnect:
        await manager.disconnect(ws)
    except Exception as e:
        logger.error("WS error: %s", e)
        await manager.disconnect(ws)
