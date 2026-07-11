"""
reels.py — Variable-grid reel strips for 6-reel 3-3-4-4-5-5 slot engine.

Each ReelStrip holds a weighted symbol pool; the optimizer adjusts float
weights which accumulate before flipping the integer counts used for sampling.
"""
from __future__ import annotations

import copy
import numpy as np

from engine.config import (
    NUM_REELS, REEL_ROWS, XWAYS_ELIGIBLE_REELS,
    MIN_SYMBOL_WEIGHT, MAX_SYMBOL_WEIGHT,
)
from engine.symbols import Symbol, NUM_SYMBOLS


# ── Default symbol weights per reel ───────────────────────────────────────────
# Higher reel index → more rows → slightly higher xWays weight
_DEFAULT_WEIGHTS: list[dict[Symbol, int]] = [
    # Reel 0 (3 rows)
    {Symbol.WILD: 3,  Symbol.SCATTER: 2,  Symbol.XWAYS: 0,
     Symbol.A: 4,  Symbol.B: 6,  Symbol.C: 8,  Symbol.D: 10, Symbol.E: 12, Symbol.F: 15},
    # Reel 1 (3 rows)
    {Symbol.WILD: 3,  Symbol.SCATTER: 2,  Symbol.XWAYS: 0,
     Symbol.A: 4,  Symbol.B: 6,  Symbol.C: 8,  Symbol.D: 10, Symbol.E: 12, Symbol.F: 15},
    # Reel 2 (4 rows) — xWays eligible
    {Symbol.WILD: 3,  Symbol.SCATTER: 2,  Symbol.XWAYS: 4,
     Symbol.A: 4,  Symbol.B: 6,  Symbol.C: 8,  Symbol.D: 9,  Symbol.E: 11, Symbol.F: 13},
    # Reel 3 (4 rows) — xWays eligible
    {Symbol.WILD: 3,  Symbol.SCATTER: 2,  Symbol.XWAYS: 4,
     Symbol.A: 4,  Symbol.B: 6,  Symbol.C: 8,  Symbol.D: 9,  Symbol.E: 11, Symbol.F: 13},
    # Reel 4 (5 rows) — locked, xWays eligible
    {Symbol.WILD: 2,  Symbol.SCATTER: 1,  Symbol.XWAYS: 5,
     Symbol.A: 3,  Symbol.B: 5,  Symbol.C: 7,  Symbol.D: 9,  Symbol.E: 11, Symbol.F: 14},
    # Reel 5 (5 rows) — locked, xWays eligible
    {Symbol.WILD: 2,  Symbol.SCATTER: 1,  Symbol.XWAYS: 5,
     Symbol.A: 3,  Symbol.B: 5,  Symbol.C: 7,  Symbol.D: 9,  Symbol.E: 11, Symbol.F: 14},
]


class ReelStrip:
    """Weighted reel strip with float-accumulator weight adjustment."""

    def __init__(self, reel_idx: int, weights: dict[Symbol, int] | None = None):
        self.reel_idx = reel_idx
        self.rows = REEL_ROWS[reel_idx]
        self.xways_eligible = reel_idx in XWAYS_ELIGIBLE_REELS

        raw = weights or _DEFAULT_WEIGHTS[reel_idx]
        self.weights: dict[Symbol, int] = dict(raw)

        # Float accumulators for sub-integer optimizer deltas
        self._float_weights: dict[Symbol, float] = {
            s: float(w) for s, w in self.weights.items()
        }
        self._probs: np.ndarray = np.array([])
        self._build()

    def _build(self) -> None:
        """Rebuild probability array from integer weights."""
        sym_ids = list(self.weights.keys())
        counts  = np.array([max(self.weights[s], 0) for s in sym_ids], dtype=np.float64)
        total   = counts.sum()
        if total == 0:
            counts[:] = 1.0
            total = len(counts)
        self._syms  = np.array([int(s) for s in sym_ids], dtype=np.int32)
        self._probs = counts / total

    def sample(self, rng: np.random.Generator, n_rows: int | None = None) -> np.ndarray:
        """Sample `n_rows` symbols (defaults to reel's own row count)."""
        k = n_rows or self.rows
        return rng.choice(self._syms, size=k, replace=True, p=self._probs)

    def add_weight_delta(self, sym: Symbol, delta: float) -> None:
        """Accumulate a float delta; only rebuild when integer flips."""
        if sym not in self._float_weights:
            return
        old_int = self.weights[sym]
        self._float_weights[sym] = float(
            np.clip(self._float_weights[sym] + delta,
                    MIN_SYMBOL_WEIGHT if sym != Symbol.XWAYS else 0,
                    MAX_SYMBOL_WEIGHT)
        )
        new_int = round(self._float_weights[sym])
        if new_int != old_int:
            self.weights[sym] = new_int
            self._build()

    def update_weight(self, sym: Symbol, value: int) -> None:
        """Direct integer weight assignment (clamps to bounds)."""
        lo = 0 if sym == Symbol.XWAYS else MIN_SYMBOL_WEIGHT
        clamped = int(np.clip(value, lo, MAX_SYMBOL_WEIGHT))
        self.weights[sym] = clamped
        self._float_weights[sym] = float(clamped)
        self._build()

    def get_probs(self) -> dict[Symbol, float]:
        return {Symbol(s): float(p) for s, p in zip(self._syms, self._probs)}


class ReelSet:
    """Collection of six ReelStrips forming the full 3-3-4-4-5-5 grid."""

    def __init__(self):
        self.reels: list[ReelStrip] = [
            ReelStrip(i) for i in range(NUM_REELS)
        ]

    def spin(self, rng: np.random.Generator, locked_reels: list[int] | None = None) -> list[np.ndarray]:
        """
        Spin all reels, returning a list of symbol arrays per reel.
        Locked reels return a placeholder (all WILD=0 by convention but
        the frontend renders them as locked; the game evaluator ignores them).
        """
        locked = set(locked_reels or [])
        grid: list[np.ndarray] = []
        for i, reel in enumerate(self.reels):
            if i in locked:
                # Locked reel → all-WILD placeholder (not scored)
                grid.append(np.full(reel.rows, Symbol.WILD, dtype=np.int32))
            else:
                grid.append(reel.sample(rng))
        return grid

    def to_dict(self) -> dict:
        return {
            f"reel_{i}": {
                str(int(sym)): float(fw)
                for sym, fw in reel._float_weights.items()
            }
            for i, reel in enumerate(self.reels)
        }

    def get_weights(self) -> dict[Symbol, list[int]]:
        result: dict[Symbol, list[int]] = {}
        for sym in Symbol:
            result[sym] = [r.weights.get(sym, 0) for r in self.reels]
        return result

    def clone(self) -> "ReelSet":
        new = ReelSet.__new__(ReelSet)
        new.reels = [copy.deepcopy(r) for r in self.reels]
        return new
