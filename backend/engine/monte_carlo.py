"""
monte_carlo.py — Fast vectorised Monte Carlo simulation for the 6-reel engine.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from engine.config import (
    NUM_REELS, REEL_ROWS, MAX_WIN_MULTIPLIER,
    MC_SPINS_PER_BLOCK, LOCKED_REELS,
)
from engine.reels import ReelSet
from engine.evaluator import evaluate_spin
from engine.bonus_engine import BonusEngine


@dataclass
class BlockResult:
    rtp:          float
    base_rtp:     float
    bonus_rtp:    float
    variance:     float
    hit_frequency: float
    max_win:      float
    n_spins:      int
    elapsed_s:    float

    def to_dict(self) -> dict:
        return {
            "rtp":           round(self.rtp, 6),
            "base_rtp":      round(self.base_rtp, 6),
            "bonus_rtp":     round(self.bonus_rtp, 6),
            "variance":      round(self.variance, 4),
            "hit_frequency": round(self.hit_frequency, 6),
            "max_win":       round(self.max_win, 2),
            "n_spins":       self.n_spins,
            "elapsed_s":     round(self.elapsed_s, 2),
        }


class MonteCarloEngine:
    """Runs bulk simulations on the current reel/bonus configuration."""

    def __init__(
        self,
        reel_set: ReelSet,
        bonus_engine: BonusEngine,
        n_spins: int = MC_SPINS_PER_BLOCK,
    ):
        self.reel_set     = reel_set
        self.bonus_engine = bonus_engine
        self.n_spins      = n_spins
        self._rng         = np.random.default_rng()
        self.history: list[BlockResult] = []

    def run_block(self, locked_reels: Optional[list[int]] = None) -> BlockResult:
        """Run n_spins and return aggregated statistics."""
        locked = list(locked_reels if locked_reels is not None else LOCKED_REELS)
        t0 = time.perf_counter()

        wins       = np.zeros(self.n_spins, dtype=np.float64)
        base_wins  = np.zeros(self.n_spins, dtype=np.float64)
        bonus_wins = np.zeros(self.n_spins, dtype=np.float64)

        for i in range(self.n_spins):
            grid   = self.reel_set.spin(self._rng, locked)
            result = evaluate_spin(grid, locked)
            bw     = 0.0
            tier   = self.bonus_engine.check_trigger(self._rng)
            if tier:
                outcome = self.bonus_engine.resolve(tier, self._rng)
                bw = outcome.win
            total = min(result.total_win + bw, MAX_WIN_MULTIPLIER)
            wins[i]       = total
            base_wins[i]  = result.base_win
            bonus_wins[i] = bw

        elapsed  = time.perf_counter() - t0
        rtp      = float(np.mean(wins))
        base_rtp = float(np.mean(base_wins))
        bon_rtp  = float(np.mean(bonus_wins))
        variance = float(np.var(wins))
        hit_freq = float(np.mean(wins > 0))
        max_win  = float(np.max(wins))

        result = BlockResult(rtp, base_rtp, bon_rtp, variance, hit_freq,
                             max_win, self.n_spins, elapsed)
        self.history.append(result)
        return result

    def payout_curve(self, n: int = 100_000) -> dict:
        """Sample n spins and return histogram / percentile data."""
        locked = list(LOCKED_REELS)
        wins = np.zeros(n, dtype=np.float64)
        for i in range(n):
            grid   = self.reel_set.spin(self._rng, locked)
            result = evaluate_spin(grid, locked)
            tier   = self.bonus_engine.check_trigger(self._rng)
            bw     = 0.0
            if tier:
                outcome = self.bonus_engine.resolve(tier, self._rng)
                bw = outcome.win
            wins[i] = min(result.total_win + bw, MAX_WIN_MULTIPLIER)

        edges  = np.array([0, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500,
                           1000, 2500, 5000, 12600])
        counts = np.histogram(wins, bins=edges)[0].tolist()
        cdf    = (np.cumsum(counts) / n).tolist()
        pcts   = {
            "p50":  float(np.percentile(wins, 50)),
            "p90":  float(np.percentile(wins, 90)),
            "p95":  float(np.percentile(wins, 95)),
            "p99":  float(np.percentile(wins, 99)),
            "p999": float(np.percentile(wins, 99.9)),
        }
        return {
            "bin_edges":  edges.tolist(),
            "counts":     counts,
            "cdf":        cdf,
            "rtp":        float(np.mean(wins)),
            "variance":   float(np.var(wins)),
            "max_win":    float(np.max(wins)),
            "percentiles": pcts,
        }
