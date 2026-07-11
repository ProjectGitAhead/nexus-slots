"""
symbols.py — Symbol definitions and pay-table lookups for 6-reel ways-to-win engine.
"""
from __future__ import annotations
from enum import IntEnum
import numpy as np

from engine.config import PAYTABLE, SCATTER_PAYS, MAX_WIN_MULTIPLIER


class Symbol(IntEnum):
    WILD    = 0  # Substitutes for all non-SCATTER, non-XWAYS symbols
    SCATTER = 1  # Triggers bonus / unlocks reels 5-6
    XWAYS   = 2  # Expands to fill all rows on landing reel → multiplies ways
    A       = 3  # Top premium
    B       = 4
    C       = 5
    D       = 6
    E       = 7
    F       = 8  # Low-value filler


SYMBOL_NAMES: dict[int, str] = {s: s.name for s in Symbol}
NUM_SYMBOLS: int = len(Symbol)


# ── Pay-table matrix ───────────────────────────────────────────────────────────
# Shape: (NUM_SYMBOLS, 7)  →  index [sym_id, n] = pay for n matching reels (0-6)
def _build_pay_matrix() -> np.ndarray:
    mat = np.zeros((NUM_SYMBOLS, 7), dtype=np.float64)
    for sym_id, counts in PAYTABLE.items():
        for count, multiplier in counts.items():
            if 0 <= count <= 6:
                mat[sym_id, count] = float(multiplier)
    return np.clip(mat, 0, MAX_WIN_MULTIPLIER)


PAY_MATRIX: np.ndarray = _build_pay_matrix()

SCATTER_PAY_ARRAY: np.ndarray = np.zeros(7, dtype=np.float64)
for _cnt, _pay in SCATTER_PAYS.items():
    if _cnt <= 6:
        SCATTER_PAY_ARRAY[_cnt] = float(_pay)


def symbol_name(sym_id: int) -> str:
    try:
        return Symbol(sym_id).name
    except ValueError:
        return f"SYM_{sym_id}"


# ── Symbol colour map (for frontend) ─────────────────────────────────────────
SYMBOL_COLORS: dict[int, str] = {
    Symbol.WILD:    "#FFD700",   # gold
    Symbol.SCATTER: "#FF4DFF",   # magenta
    Symbol.XWAYS:   "#00FFCC",   # cyan
    Symbol.A:       "#FF3333",   # red
    Symbol.B:       "#FF8800",   # orange
    Symbol.C:       "#FFEE00",   # yellow
    Symbol.D:       "#44FF44",   # green
    Symbol.E:       "#44AAFF",   # blue
    Symbol.F:       "#9966FF",   # purple
}

SYMBOL_EMOJI: dict[int, str] = {
    Symbol.WILD:    "★",
    Symbol.SCATTER: "◆",
    Symbol.XWAYS:   "✕",
    Symbol.A:       "A",
    Symbol.B:       "B",
    Symbol.C:       "C",
    Symbol.D:       "D",
    Symbol.E:       "E",
    Symbol.F:       "F",
}
