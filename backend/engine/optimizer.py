"""
optimizer.py — Background autonomous RTP optimizer for the 6-reel engine.

Runs continuous Monte Carlo simulations in a daemon thread. After each block:
  1. Measures RTP vs target
  2. Adjusts reel weights via float accumulator (add_weight_delta)
  3. Adjusts bonus probabilities
  4. Emits an OptimizerState snapshot (thread-safe via Lock)

The snapshot is broadcast to all WebSocket clients by the FastAPI server.
"""
from __future__ import annotations

import json
import math
import threading
import time
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any, Callable, Dict, Optional

import numpy as np

from engine.config import (
    TARGET_RTP, RTP_TOLERANCE,
    TARGET_VARIANCE_MIN, TARGET_VARIANCE_MAX, CONVERGENCE_VARIANCE_MAX,
    LEARNING_RATE_RTP, LEARNING_RATE_VAR, LEARNING_RATE_BONUS,
    MAX_OPTIMIZATION_ITERATIONS, OPTIMIZER_LOG_INTERVAL,
    MC_STABILITY_BLOCKS, MC_SPINS_PER_BLOCK,
    BONUS_COMMON_EV_SHARE, BONUS_RARE_EV_SHARE, BONUS_EXTREME_EV_SHARE,
    BONUS_COMMON_BASE_PROB, BONUS_RARE_BASE_PROB, BONUS_EXTREME_BASE_PROB,
)
from engine.reels import ReelSet
from engine.bonus_engine import BonusEngine
from engine.monte_carlo import MonteCarloEngine, BlockResult
from engine.symbols import Symbol


# ── RTP-adjustment helpers ─────────────────────────────────────────────────────
_HIGH_VALUE_SYMS = [Symbol.WILD, Symbol.A, Symbol.B]
_LOW_VALUE_SYMS  = [Symbol.E, Symbol.F]


def _rtp_weight_delta(rtp_error: float, lr: float, high_syms: list) -> Dict[Symbol, float]:
    """Return per-symbol deltas that nudge RTP toward target."""
    delta = math.tanh(rtp_error * 10) * lr
    result: Dict[Symbol, float] = {}
    for sym in high_syms:
        result[sym] = delta
    for sym in _LOW_VALUE_SYMS:
        result[sym] = -delta * 0.5
    return result


def _variance_weight_delta(var_error: float, lr: float) -> Dict[Symbol, float]:
    """Widen/narrow distribution to move variance toward target band."""
    delta = math.tanh(var_error * 0.01) * lr
    result: Dict[Symbol, float] = {}
    for sym in [Symbol.WILD, Symbol.A]:
        result[sym] = delta * 2
    for sym in _LOW_VALUE_SYMS:
        result[sym] = -delta
    return result


# ── State dataclass ────────────────────────────────────────────────────────────
@dataclass
class OptimizerState:
    iteration:     int   = 0
    current_rtp:   float = 0.0
    current_var:   float = 0.0
    rtp_error:     float = 0.0
    var_error:     float = 0.0
    stable_blocks: int   = 0
    converged:     bool  = False
    phase:         str   = "idle"   # "idle" | "running" | "converged" | "stopped"
    elapsed_s:     float = 0.0
    last_block:    dict  = field(default_factory=dict)
    history:       list  = field(default_factory=list)


class RTPOptimizer:
    """Autonomous background optimizer — can run as daemon or step-by-step."""

    _RTP_SYMBOLS_HIGH = _HIGH_VALUE_SYMS

    def __init__(
        self,
        reel_set: ReelSet,
        bonus_engine: BonusEngine,
        n_spins_per_block: int = MC_SPINS_PER_BLOCK,
        log_path: str | None = None,
        on_update: Callable[[OptimizerState], None] | None = None,
    ):
        self.reel_set     = reel_set
        self.bonus_engine = bonus_engine
        self._mc          = MonteCarloEngine(reel_set, bonus_engine, n_spins_per_block)
        self._log_path    = Path(log_path) if log_path else None
        self.on_update    = on_update

        self._lock   = threading.Lock()
        self._stop   = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.state   = OptimizerState()

        if self._log_path:
            self._log_path.parent.mkdir(parents=True, exist_ok=True)

    # ── Public control ─────────────────────────────────────────────────────
    def start(self, daemon: bool = True) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        with self._lock:
            self.state.phase = "running"
        self._thread = threading.Thread(target=self._loop, daemon=daemon)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=10)
        with self._lock:
            if self.state.phase == "running":
                self.state.phase = "stopped"

    def is_running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def get_state(self) -> OptimizerState:
        with self._lock:
            import copy
            return copy.copy(self.state)

    # ── Main loop ──────────────────────────────────────────────────────────
    def _loop(self) -> None:
        stable_streak = 0
        t_start = time.perf_counter()

        for iteration in range(1, MAX_OPTIMIZATION_ITERATIONS + 1):
            if self._stop.is_set():
                break

            block = self._mc.run_block()

            rtp_error = TARGET_RTP - block.rtp
            var_error = 0.0
            if block.variance < TARGET_VARIANCE_MIN:
                var_error = TARGET_VARIANCE_MIN - block.variance
            elif block.variance > TARGET_VARIANCE_MAX:
                var_error = TARGET_VARIANCE_MAX - block.variance

            # Payout-curve analysis
            curve = self._mc.payout_curve(n=50_000)
            p90   = curve["percentiles"]["p90"]
            p99   = curve["percentiles"]["p99"]
            tail_ratio = (p99 / p90) if p90 > 0 else 1.0
            if tail_ratio < 3.0 and var_error > 0:
                var_error *= 1.5

            curve_summary = {
                "p90": round(p90, 2), "p99": round(p99, 2),
                "tail_ratio": round(tail_ratio, 3),
            }

            self._adjust_reel_weights(rtp_error, var_error, block)
            self._adjust_bonus_probs(block)

            # Rolling convergence criterion
            recent_rtps = [b.rtp for b in self._mc.history[-MC_STABILITY_BLOCKS:]]
            recent_vars = [b.variance for b in self._mc.history[-MC_STABILITY_BLOCKS:]]
            roll_rtp_mean   = float(np.mean(recent_rtps)) if recent_rtps else block.rtp
            roll_var_median = float(np.median(recent_vars)) if recent_vars else block.variance

            rtp_ok = (len(recent_rtps) >= MC_STABILITY_BLOCKS and
                      abs(roll_rtp_mean - TARGET_RTP) <= RTP_TOLERANCE)
            var_ok = TARGET_VARIANCE_MIN <= roll_var_median <= CONVERGENCE_VARIANCE_MAX

            if rtp_ok and var_ok:
                stable_streak += 1
            else:
                stable_streak = 0

            converged = stable_streak >= MC_STABILITY_BLOCKS
            elapsed   = time.perf_counter() - t_start

            iter_record = {
                "iteration":     iteration,
                "rtp":           block.rtp,
                "rtp_error":     rtp_error,
                "variance":      block.variance,
                "var_error":     var_error,
                "rolling_rtp":   roll_rtp_mean,
                "stable_streak": stable_streak,
                "converged":     converged,
                "weights":       self.reel_set.to_dict(),
                "bonus_probs":   self.bonus_engine.probs.to_dict(),
                "elapsed_s":     elapsed,
                "payout_curve":  curve_summary,
            }

            with self._lock:
                self.state.iteration     = iteration
                self.state.current_rtp   = block.rtp
                self.state.current_var   = block.variance
                self.state.rtp_error     = rtp_error
                self.state.var_error     = var_error
                self.state.stable_blocks = stable_streak
                self.state.converged     = converged
                self.state.elapsed_s     = elapsed
                self.state.last_block    = block.to_dict()
                self.state.history.append(iter_record)

            self._log(iter_record)

            if self.on_update:
                self.on_update(self.get_state())

            if converged:
                with self._lock:
                    self.state.phase = "converged"
                break

        with self._lock:
            if self.state.phase == "running":
                self.state.phase = "stopped"

    # ── Weight adjustment ──────────────────────────────────────────────────
    def _adjust_reel_weights(self, rtp_error: float, var_error: float,
                              block: BlockResult) -> None:
        rtp_deltas = _rtp_weight_delta(rtp_error, LEARNING_RATE_RTP, self._RTP_SYMBOLS_HIGH)
        var_deltas = _variance_weight_delta(var_error, LEARNING_RATE_VAR)

        combined: Dict[Symbol, float] = {}
        for sym, delta in {**rtp_deltas, **var_deltas}.items():
            combined[sym] = combined.get(sym, 0.0) + delta

        for sym, delta in combined.items():
            for reel in self.reel_set.reels:
                reel.add_weight_delta(sym, delta)

        if abs(rtp_error) > RTP_TOLERANCE:
            fill_delta = -sum(rtp_deltas.values()) * 0.5
            for reel in self.reel_set.reels:
                reel.add_weight_delta(Symbol.F, fill_delta)

    def _adjust_bonus_probs(self, block: BlockResult) -> None:
        target_ev_common     = TARGET_RTP * BONUS_COMMON_EV_SHARE
        target_ev_rare       = TARGET_RTP * BONUS_RARE_EV_SHARE
        target_ev_ultra_rare = TARGET_RTP * BONUS_EXTREME_EV_SHARE

        actual_ev = block.bonus_rtp
        total_target = target_ev_common + target_ev_rare + target_ev_ultra_rare

        if total_target > 0 and actual_ev > 0:
            ratio = actual_ev / total_target
            adj   = LEARNING_RATE_BONUS * (1.0 - ratio)
            self.bonus_engine.probs.common     += adj * BONUS_COMMON_BASE_PROB
            self.bonus_engine.probs.rare       += adj * BONUS_RARE_BASE_PROB
            self.bonus_engine.probs.ultra_rare += adj * BONUS_EXTREME_BASE_PROB
            self.bonus_engine.probs.clamp()

    # ── Logging ────────────────────────────────────────────────────────────
    def _log(self, record: dict) -> None:
        if not self._log_path:
            return
        with open(self._log_path, "a") as f:
            f.write(json.dumps(record) + "\n")

    # ── Synchronous single-step (for testing) ─────────────────────────────
    def step(self) -> BlockResult:
        block = self._mc.run_block()
        rtp_error = TARGET_RTP - block.rtp
        var_error = 0.0
        if block.variance < TARGET_VARIANCE_MIN:
            var_error = TARGET_VARIANCE_MIN - block.variance
        elif block.variance > TARGET_VARIANCE_MAX:
            var_error = TARGET_VARIANCE_MAX - block.variance

        curve = self._mc.payout_curve(n=20_000)
        p90   = curve["percentiles"]["p90"]
        p99   = curve["percentiles"]["p99"]
        if p90 > 0 and (p99 / p90) < 3.0 and var_error > 0:
            var_error *= 1.5

        self._adjust_reel_weights(rtp_error, var_error, block)
        self._adjust_bonus_probs(block)
        return block
