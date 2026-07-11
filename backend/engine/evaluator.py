"""
evaluator.py — Ways-to-win evaluator for the 6-reel 3-3-4-4-5-5 grid.

Win mechanic: symbol appears on N consecutive reels from left → ways win.
Ways count = product of occurrences per reel (or full-reel-count for xWays).
Win = ways × base_pay × total_bet
"""
from __future__ import annotations

import numpy as np
from dataclasses import dataclass, field
from typing import Optional

from engine.config import (
    REEL_ROWS, MIN_MATCH_REELS, NUM_REELS, MAX_WIN_MULTIPLIER,
    LOCKED_REELS, SCATTER_UNLOCK_THRESHOLD,
)
from engine.symbols import Symbol, PAY_MATRIX, SCATTER_PAY_ARRAY


@dataclass
class WinLine:
    symbol: int
    reel_count: int
    ways: int
    pay_per_way: float
    total_pay: float       # ways × pay_per_way (in total-bet units)


@dataclass
class SpinResult:
    grid: list[list[int]]            # grid[reel][row]
    win_lines: list[WinLine]
    base_win: float                  # total-bet units
    scatter_count: int
    scatters_unlock_reels: bool      # True when scatter triggers reel unlock
    xways_reels: list[int]          # reels where xWays expanded
    locked_reels: list[int]
    bonus_trigger: Optional[str]     # "common" | "rare" | "ultra_rare" | None
    total_win: float                 # capped at MAX_WIN_MULTIPLIER


def evaluate_spin(
    grid: list[np.ndarray],
    locked_reels: list[int],
    total_bet: float = 1.0,
) -> SpinResult:
    """
    Evaluate a single spin grid.

    Args:
        grid:         List of 1-D symbol arrays, one per reel.
        locked_reels: Reel indices that are locked (not scored).
        total_bet:    Total bet (all ways × line bet), used for scatter pay.
    """
    active_reels = [i for i in range(NUM_REELS) if i not in locked_reels]
    grid_lists   = [list(int(s) for s in grid[i]) for i in range(NUM_REELS)]

    # ── xWays detection ────────────────────────────────────────────────────────
    xways_reels: list[int] = []
    for r in active_reels:
        if Symbol.XWAYS in grid[r]:
            xways_reels.append(r)

    # ── Scatter count (all active reels) ──────────────────────────────────────
    scatter_count = sum(
        int(np.sum(grid[r] == int(Symbol.SCATTER)))
        for r in active_reels
    )
    scatters_unlock = scatter_count >= SCATTER_UNLOCK_THRESHOLD and bool(locked_reels)

    # ── Ways-to-win evaluation ─────────────────────────────────────────────────
    win_lines: list[WinLine] = []
    total_base_win = 0.0

    # Evaluate each non-SCATTER, non-XWAYS, non-WILD symbol (WILD handled as sub)
    scoring_syms = [s for s in Symbol if s not in (Symbol.SCATTER, Symbol.XWAYS)]

    for sym in scoring_syms:
        sym_id = int(sym)
        reel_counts: list[int] = []

        for r in active_reels:
            col = grid[r]
            if sym == Symbol.WILD:
                count = int(np.sum(col == sym_id))
            else:
                # WILD substitutes
                count = int(np.sum((col == sym_id) | (col == int(Symbol.WILD))))

            if r in xways_reels:
                # xWays reel: counts as ALL rows regardless of symbol occurrences
                # (xWays itself is not the matching symbol, it just expands ways)
                actual = int(np.sum(col == sym_id)) + int(np.sum(col == int(Symbol.WILD)))
                if actual > 0:
                    count = REEL_ROWS[r]   # full reel contributes
                else:
                    count = 0

            reel_counts.append(count)

        # Count consecutive reels from left with at least 1 hit
        match_reels = 0
        ways = 1
        for cnt in reel_counts:
            if cnt == 0:
                break
            match_reels += 1
            ways *= cnt

        if match_reels < MIN_MATCH_REELS:
            continue

        pay_per_way = float(PAY_MATRIX[sym_id, min(match_reels, 6)])
        if pay_per_way == 0:
            continue

        win = ways * pay_per_way
        win_lines.append(WinLine(sym_id, match_reels, ways, pay_per_way, win))
        total_base_win += win

    # ── Scatter pay ───────────────────────────────────────────────────────────
    sc_idx = min(scatter_count, 6)
    scatter_pay = float(SCATTER_PAY_ARRAY[sc_idx]) if scatter_count >= 3 else 0.0

    raw_total = total_base_win + scatter_pay
    capped    = min(raw_total, MAX_WIN_MULTIPLIER)

    return SpinResult(
        grid              = grid_lists,
        win_lines         = win_lines,
        base_win          = total_base_win,
        scatter_count     = scatter_count,
        scatters_unlock_reels = scatters_unlock,
        xways_reels       = xways_reels,
        locked_reels      = list(locked_reels),
        bonus_trigger     = None,   # set by SlotMachine after RNG bonus check
        total_win         = capped,
    )


def evaluate_batch(
    grids: list[list[np.ndarray]],
    locked_reels: list[int],
) -> list[SpinResult]:
    return [evaluate_spin(g, locked_reels) for g in grids]
