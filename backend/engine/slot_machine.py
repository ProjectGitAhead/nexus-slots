"""
slot_machine.py — High-level SlotMachine facade for single-spin resolution.

Coordinates ReelSet → evaluate_spin → BonusEngine into one call and
surfaces a clean SpinResult dict suitable for WebSocket JSON serialization.
"""
from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, asdict, field
from typing import Optional, Any

import numpy as np

from engine.config import (
    REEL_ROWS, NUM_REELS, LOCKED_REELS, MAX_WIN_MULTIPLIER,
)
from engine.reels import ReelSet
from engine.evaluator import evaluate_spin, SpinResult
from engine.bonus_engine import BonusEngine, BonusOutcome
from engine.symbols import Symbol, SYMBOL_NAMES, SYMBOL_COLORS, SYMBOL_EMOJI


class SlotMachine:
    """
    Single-game facade used by the WebSocket handler and the FastAPI REST layer.
    """

    def __init__(self, total_bet: float = 1.0):
        self.total_bet   = total_bet
        self.reel_set    = ReelSet()
        self.bonus_engine = BonusEngine()
        self._rng        = np.random.default_rng()

        # Session accumulators
        self._session_spins  = 0
        self._session_wagered = 0.0
        self._session_won     = 0.0

        # Reel lock state (reels 4 & 5 start locked in base game)
        self._locked_reels: list[int] = list(LOCKED_REELS)

    # ── Core spin ─────────────────────────────────────────────────────────────
    def spin(self) -> dict[str, Any]:
        """
        Execute one full spin and return a JSON-serializable dict.
        """
        spin_id = str(uuid.uuid4())[:8]

        # Spin the reels
        grid = self.reel_set.spin(self._rng, self._locked_reels)

        # Evaluate
        result = evaluate_spin(grid, self._locked_reels)

        # Bonus check
        bonus_data: Optional[dict] = None
        tier = self.bonus_engine.check_trigger(self._rng)
        if tier:
            outcome = self.bonus_engine.resolve(tier, self._rng)
            bonus_data = {
                "tier":       outcome.tier,
                "win":        round(outcome.win, 4),
                "spins":      outcome.spins_used,
                "multiplier": outcome.multiplier,
                "label":      outcome.label,
            }
            result.bonus_trigger = tier

        # Compute total win including bonus
        bonus_win  = bonus_data["win"] if bonus_data else 0.0
        total_win  = min(result.total_win + bonus_win, MAX_WIN_MULTIPLIER)

        # Unlock reels if scatters trigger
        newly_unlocked: list[int] = []
        if result.scatters_unlock_reels:
            newly_unlocked = list(self._locked_reels)
            self._locked_reels = []

        # Session accounting
        self._session_spins   += 1
        self._session_wagered += self.total_bet
        self._session_won     += total_win * self.total_bet

        return {
            "spin_id":        spin_id,
            "grid":           result.grid,          # list[list[int]]
            "reel_rows":      REEL_ROWS,
            "win_lines": [
                {
                    "symbol":      wl.symbol,
                    "symbol_name": SYMBOL_NAMES.get(wl.symbol, "?"),
                    "reel_count":  wl.reel_count,
                    "ways":        wl.ways,
                    "pay_per_way": round(wl.pay_per_way, 4),
                    "total_pay":   round(wl.total_pay, 4),
                }
                for wl in result.win_lines
            ],
            "base_win":        round(result.base_win, 4),
            "scatter_count":   result.scatter_count,
            "xways_reels":     result.xways_reels,
            "locked_reels":    self._locked_reels,
            "newly_unlocked":  newly_unlocked,
            "bonus":           bonus_data,
            "total_win":       round(total_win, 4),
            "total_bet":       self.total_bet,
        }

    def set_bet(self, bet: float) -> None:
        self.total_bet = max(0.1, min(float(bet), 1000.0))

    def reset_reel_locks(self) -> None:
        self._locked_reels = list(LOCKED_REELS)

    def session_stats(self) -> dict:
        rtp = (self._session_won / self._session_wagered) if self._session_wagered > 0 else 0.0
        return {
            "spins":   self._session_spins,
            "wagered": round(self._session_wagered, 2),
            "won":     round(self._session_won, 2),
            "rtp":     round(rtp, 4),
        }

    def game_config(self) -> dict:
        return {
            "num_reels":    NUM_REELS,
            "reel_rows":    REEL_ROWS,
            "locked_reels": list(LOCKED_REELS),
            "total_bet":    self.total_bet,
            "max_win":      MAX_WIN_MULTIPLIER,
            "symbol_names": {str(k): v for k, v in SYMBOL_NAMES.items()},
            "symbol_colors": {str(k): v for k, v in SYMBOL_COLORS.items()},
            "symbol_emojis": {str(k): v for k, v in SYMBOL_EMOJI.items()},
            "bonus_probs":  self.bonus_engine.probs.to_dict(),
        }
