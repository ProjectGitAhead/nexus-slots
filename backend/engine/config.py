"""
config.py — Central configuration for the 6-Reel Variable-Grid Slot Engine.

Grid layout: 3-3-4-4-5-5 (reels 1-2: 3 rows, 3-4: 4 rows, 5-6: 5 rows)
Win mechanic: Ways-to-win (not paylines)
Max ways: 3×3×4×4×5×5 = 3 600 ways base, expandable with xWays
"""

# ── Game Layout ────────────────────────────────────────────────────────────────
NUM_REELS: int = 6
# Variable rows per reel (3-3-4-4-5-5)
REEL_ROWS: list = [3, 3, 4, 4, 5, 5]
# Locked reels (indices 4 & 5, i.e. reels 5 & 6) — unlocked by scatters
LOCKED_REELS: list = [4, 5]

# Ways-to-win (base, with no xWays): 3×3×4×4×5×5
BASE_WAYS: int = 3 * 3 * 4 * 4 * 5 * 5  # = 3 600

# Minimum matching reels for a ways win
MIN_MATCH_REELS: int = 3

# ── RTP Targets ────────────────────────────────────────────────────────────────
TARGET_RTP: float = 0.96
RTP_TOLERANCE: float = 0.0050     # ±0.50% on rolling 5-block mean (±1.2σ)

# Max single-spin win cap
MAX_WIN_MULTIPLIER: int = 12_600

# ── Volatility ─────────────────────────────────────────────────────────────────
TARGET_VARIANCE_MIN: float = 50.0
TARGET_VARIANCE_MAX: float = 130.0
CONVERGENCE_VARIANCE_MAX: float = 180.0   # median-robust cap

# ── xWays Symbol ──────────────────────────────────────────────────────────────
# xWays symbols appear on reels 3-6 only. When one lands on a reel, it
# expands to fill ALL rows of that reel, multiplying ways for that reel
# by REEL_ROWS[reel] instead of counting individual occurrences.
XWAYS_ELIGIBLE_REELS: list = [2, 3, 4, 5]   # 0-indexed

# ── Scatter / Free Spins ──────────────────────────────────────────────────────
# Scatters on 3+ of the first 4 reels unlock reels 5-6 and trigger free spins.
SCATTER_UNLOCK_THRESHOLD: int = 3   # scatters needed to unlock locked reels
SCATTER_PAYS: dict = {3: 2, 4: 10, 5: 50, 6: 200}

# ── Bonus Features ─────────────────────────────────────────────────────────────
BONUS_COMMON_BASE_PROB: float    = 1 / 50
BONUS_RARE_BASE_PROB: float      = 1 / 500
BONUS_EXTREME_BASE_PROB: float   = 1 / 5_000

BONUS_PROB_MIN_SCALE: float = 0.40
BONUS_PROB_MAX_SCALE: float = 2.50

BONUS_COMMON_EV_SHARE: float  = 0.20
BONUS_RARE_EV_SHARE: float    = 0.12
BONUS_EXTREME_EV_SHARE: float = 0.09

# ── Monte Carlo ────────────────────────────────────────────────────────────────
MC_SPINS_PER_BLOCK: int        = 500_000   # per block (reduced for 6-reel speed)
MC_STABILITY_BLOCKS: int       = 5
MC_STABILITY_RTP_THRESHOLD: float = 0.020
MC_STABILITY_VAR_THRESHOLD: float = 30.0

# ── Background Optimizer ───────────────────────────────────────────────────────
MAX_OPTIMIZATION_ITERATIONS: int = 500
LEARNING_RATE_RTP: float         = 0.50
LEARNING_RATE_VAR: float         = 0.10
LEARNING_RATE_BONUS: float       = 0.05
OPTIMIZER_LOG_INTERVAL: int      = 5

MIN_SYMBOL_WEIGHT: int = 1
MAX_SYMBOL_WEIGHT: int = 40

# ── Pay-table (ways pay, per-way multiplier of total-bet) ────────────────────
# Win = ways × pay_per_way.  4 active reels (3-3-4-4).
# Base game targets ~45% RTP; bonus covers ~51%.
PAYTABLE: dict = {
    0: {3: 0.200, 4: 1.00,  5: 6.0,   6: 30.0},  # WILD  (highest)
    3: {3: 0.160, 4: 0.80,  5: 5.0,   6: 25.0},  # A
    4: {3: 0.100, 4: 0.50,  5: 3.0,   6: 15.0},  # B
    5: {3: 0.060, 4: 0.28,  5: 1.4,   6: 7.0},   # C
    6: {3: 0.030, 4: 0.140, 5: 0.5,   6: 2.5},   # D
    7: {3: 0.015, 4: 0.070, 5: 0.25,  6: 1.2},   # E
    8: {3: 0.008, 4: 0.035, 5: 0.10,  6: 0.5},   # F
}

# ── Bonus Feature Parameters ───────────────────────────────────────────────────
FREE_SPINS_COUNT: int           = 12
FREE_SPINS_MULTIPLIER: float    = 2.0
FREE_SPINS_RETRIGGER_PROB: float = 0.10

CASCADE_SPINS_COUNT: int        = 15
CASCADE_MULTIPLIER_START: float = 1.0
CASCADE_MULTIPLIER_STEP: float  = 0.5

JACKPOT_SPIN_COUNT: int         = 20
JACKPOT_MAX_WIN: int            = MAX_WIN_MULTIPLIER
JACKPOT_PICK_WINS: list         = [500, 1000, 2500, 5000, 12600]
JACKPOT_PICK_WEIGHTS: list      = [98, 1.5, 0.3, 0.15, 0.05]
