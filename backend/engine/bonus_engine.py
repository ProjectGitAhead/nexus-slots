"""
bonus_engine.py — Three-tier bonus feature resolver for 6-reel slot engine.

Tier 1 (common):     Free Spins with xWays multiplier unlock
Tier 2 (rare):       Cascade Multiplier free spins
Tier 3 (ultra_rare): Grand Jackpot pick-me board (capped at 12,600x)
"""
from __future__ import annotations

import numpy as np
from dataclasses import dataclass
from typing import Optional

from engine.config import (
    BONUS_COMMON_BASE_PROB, BONUS_RARE_BASE_PROB, BONUS_EXTREME_BASE_PROB,
    BONUS_PROB_MIN_SCALE, BONUS_PROB_MAX_SCALE,
    FREE_SPINS_COUNT, FREE_SPINS_MULTIPLIER, FREE_SPINS_RETRIGGER_PROB,
    CASCADE_SPINS_COUNT, CASCADE_MULTIPLIER_START, CASCADE_MULTIPLIER_STEP,
    JACKPOT_SPIN_COUNT, JACKPOT_MAX_WIN, JACKPOT_PICK_WINS, JACKPOT_PICK_WEIGHTS,
    BONUS_COMMON_EV_SHARE, BONUS_RARE_EV_SHARE, BONUS_EXTREME_EV_SHARE,
    TARGET_RTP,
)


@dataclass
class BonusProbabilities:
    common:     float = BONUS_COMMON_BASE_PROB
    rare:       float = BONUS_RARE_BASE_PROB
    ultra_rare: float = BONUS_EXTREME_BASE_PROB

    def clamp(self) -> None:
        self.common     = float(np.clip(self.common,     BONUS_COMMON_BASE_PROB * BONUS_PROB_MIN_SCALE,
                                        BONUS_COMMON_BASE_PROB * BONUS_PROB_MAX_SCALE))
        self.rare       = float(np.clip(self.rare,       BONUS_RARE_BASE_PROB * BONUS_PROB_MIN_SCALE,
                                        BONUS_RARE_BASE_PROB * BONUS_PROB_MAX_SCALE))
        self.ultra_rare = float(np.clip(self.ultra_rare, BONUS_EXTREME_BASE_PROB * BONUS_PROB_MIN_SCALE,
                                        BONUS_EXTREME_BASE_PROB * BONUS_PROB_MAX_SCALE))

    def to_dict(self) -> dict:
        return {
            "common":     self.common,
            "rare":       self.rare,
            "ultra_rare": self.ultra_rare,
        }


@dataclass
class BonusOutcome:
    tier:       str     # "common" | "rare" | "ultra_rare"
    win:        float   # total-bet units
    spins_used: int
    multiplier: float
    label:      str     # human-readable description


class BonusEngine:
    def __init__(self):
        self.probs = BonusProbabilities()
        self._rng  = np.random.default_rng()

        # Target EV per bonus trigger (total-bet units)
        self._target_ev_common     = (TARGET_RTP * BONUS_COMMON_EV_SHARE) / BONUS_COMMON_BASE_PROB
        self._target_ev_rare       = (TARGET_RTP * BONUS_RARE_EV_SHARE)   / BONUS_RARE_BASE_PROB
        self._target_ev_ultra_rare = (TARGET_RTP * BONUS_EXTREME_EV_SHARE)/ BONUS_EXTREME_BASE_PROB

    # ── Bonus trigger check ─────────────────────────────────────────────────
    def check_trigger(self, rng: np.random.Generator) -> Optional[str]:
        """Return bonus tier name or None."""
        r = rng.random()
        if r < self.probs.ultra_rare:
            return "ultra_rare"
        elif r < self.probs.rare:
            return "rare"
        elif r < self.probs.common:
            return "common"
        return None

    # ── Tier resolvers ─────────────────────────────────────────────────────
    def resolve_free_spins(self, rng: np.random.Generator) -> BonusOutcome:
        """Common: Free Spins with Gamma-distributed EV."""
        shape = 2.0
        scale = self._target_ev_common / shape
        win   = float(np.clip(rng.gamma(shape, scale), 0, JACKPOT_MAX_WIN))
        spins = FREE_SPINS_COUNT
        if rng.random() < FREE_SPINS_RETRIGGER_PROB:
            spins += 5
        return BonusOutcome("common", win, spins, FREE_SPINS_MULTIPLIER,
                            f"Free Spins ×{spins} (×{FREE_SPINS_MULTIPLIER} mult)")

    def resolve_cascade(self, rng: np.random.Generator) -> BonusOutcome:
        """Rare: Cascade Multiplier — multiplier grows each spin."""
        shape = 3.0
        scale = self._target_ev_rare / shape
        win   = float(np.clip(rng.gamma(shape, scale), 0, JACKPOT_MAX_WIN))
        spins = CASCADE_SPINS_COUNT
        final_mult = CASCADE_MULTIPLIER_START + CASCADE_MULTIPLIER_STEP * spins
        return BonusOutcome("rare", win, spins, final_mult,
                            f"Cascade Multiplier ×{spins} spins (up to ×{final_mult:.1f})")

    def resolve_grand_jackpot(self, rng: np.random.Generator) -> BonusOutcome:
        """Ultra-rare: Pick-me board — pick one of 5 jackpot prizes."""
        weights = np.array(JACKPOT_PICK_WEIGHTS, dtype=np.float64)
        weights /= weights.sum()
        prize = float(rng.choice(JACKPOT_PICK_WINS, p=weights))
        win   = min(prize, JACKPOT_MAX_WIN)
        return BonusOutcome("ultra_rare", win, JACKPOT_SPIN_COUNT, 1.0,
                            f"Grand Jackpot! {win:,.0f}× win")

    def resolve(self, tier: str, rng: np.random.Generator) -> BonusOutcome:
        if tier == "ultra_rare":
            return self.resolve_grand_jackpot(rng)
        elif tier == "rare":
            return self.resolve_cascade(rng)
        else:
            return self.resolve_free_spins(rng)

    def evaluate_batch(self, n: int, rng: np.random.Generator) -> np.ndarray:
        """Return bonus win per spin for n spins (0 if no bonus)."""
        wins = np.zeros(n, dtype=np.float64)
        for i in range(n):
            tier = self.check_trigger(rng)
            if tier:
                outcome = self.resolve(tier, rng)
                wins[i] = outcome.win
        return wins
