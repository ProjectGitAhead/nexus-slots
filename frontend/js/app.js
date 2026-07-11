/**
 * app.js — Main orchestrator for NEXUS SLOTS
 * Manages state, WebSocket routing, UI interactions,
 * and coordinates CanvasRenderer + DevDashboard.
 */

/* ─── Constants ────────────────────────────────────────── */
const DEFAULT_CONFIG = {
  num_reels:     6,
  reel_rows:     [3, 3, 4, 4, 5, 5],
  locked_reels:  [4, 5],
  symbol_colors: {
    WILD:    '#FFD700',
    SCATTER: '#FF4DFF',
    XWAYS:   '#00FFCC',
    A:       '#FF3333',
    B:       '#FF8800',
    C:       '#FFEE00',
    D:       '#44FF44',
    E:       '#44AAFF',
    F:       '#9966FF',
  },
  symbol_emojis: {
    WILD: '★', SCATTER: '◆', XWAYS: '∞',
    A: 'A', B: 'B', C: 'C', D: 'D', E: 'E', F: 'F',
  },
  bonus_probs: {},
};

const BET_PRESETS = [0.5, 1, 2, 5, 10];
const AUTO_OPTIONS = [10, 25, 50, 100];

/* ─── App State ────────────────────────────────────────── */
const state = {
  config:           { ...DEFAULT_CONFIG },
  grid:             null,
  lockedReels:      [4, 5],
  xwaysReels:       [],
  currentBet:       1.0,
  isSpinning:       false,
  autoSpinEnabled:  false,
  autoSpinsTotal:   10,
  autoSpinsLeft:    0,
  session: {
    spins:    0,
    wagered:  0,
    won:      0,
  },
  lastSpinResult:   null,
};

/* ─── Module refs ──────────────────────────────────────── */
let wsClient      = null;
let canvasRenderer = null;
let devDashboard  = null;

/* ─── Init ─────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  initStarfield();
  initRenderer();
  initWS();
  initUI();
  drawInitialGrid();
});

/* ─── Starfield background ─────────────────────────────── */
function initStarfield() {
  const canvas = document.getElementById('star-canvas');
  if (!canvas) return;
  const ctx  = canvas.getContext('2d');
  let stars  = [];
  let W, H;

  function resize() {
    W = canvas.width  = window.innerWidth;
    H = canvas.height = window.innerHeight;
  }

  function spawnStars() {
    stars = [];
    const count = Math.floor((W * H) / 5000);
    for (let i = 0; i < count; i++) {
      stars.push({
        x: Math.random() * W,
        y: Math.random() * H,
        r: Math.random() * 1.2 + 0.3,
        alpha: Math.random() * 0.6 + 0.1,
        twinkleSpeed: Math.random() * 0.008 + 0.002,
        twinklePhase: Math.random() * Math.PI * 2,
      });
    }
  }

  function drawStars(ts) {
    ctx.clearRect(0, 0, W, H);
    for (const s of stars) {
      const a = s.alpha * (0.5 + 0.5 * Math.sin(s.twinklePhase + ts * s.twinkleSpeed));
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(200,210,255,${a})`;
      ctx.fill();
    }
    requestAnimationFrame(drawStars);
  }

  resize();
  spawnStars();
  window.addEventListener('resize', () => { resize(); spawnStars(); });
  requestAnimationFrame(drawStars);
}

/* ─── Canvas Renderer ──────────────────────────────────── */
function initRenderer() {
  const canvas = document.getElementById('reel-canvas');
  if (!canvas) return;
  canvasRenderer = new CanvasRenderer(canvas, state.config);
}

/* ─── WebSocket ────────────────────────────────────────── */
function initWS() {
  // Detect backend URL — same host in Docker, localhost in dev
  const proto    = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host     = location.hostname === '' || location.hostname === 'file' ? 'localhost' : location.hostname;
  const wsUrl    = `${proto}//${host}:8000/ws`;

  wsClient = new WSClient(wsUrl);

  wsClient
    .on('_connected',    onConnected)
    .on('_disconnected', onDisconnected)
    .on('_reconnecting', onReconnecting)
    .on('config',        onConfig)
    .on('reel_reveal',   onReelReveal)
    .on('spin_result',   onSpinResult)
    .on('optimizer_update', onOptimizerUpdate)
    .on('pong',          () => {});
}

function onConnected() {
  setStatusDot(true);
  showToast('Connected to server', 'cyan');
}

function onDisconnected(msg) {
  setStatusDot(false);
  showToast(`Disconnected (code ${msg.code})`, 'red');
}

function onReconnecting(msg) {
  setStatusDot(false);
  showToast(`Reconnecting in ${(msg.delay / 1000).toFixed(0)}s… (attempt ${msg.attempt})`, 'orange');
}

function setStatusDot(connected) {
  const dot   = document.getElementById('status-dot');
  const label = document.getElementById('status-label');
  if (!dot) return;
  dot.className = connected ? 'connected' : '';
  if (label) label.textContent = connected ? 'LIVE' : 'OFFLINE';
}

/* ─── WebSocket Message Handlers ──────────────────────── */
function onConfig(msg) {
  state.config      = { ...DEFAULT_CONFIG, ...msg };
  state.lockedReels = msg.locked_reels || [4, 5];
  state.xwaysReels  = [];

  // Reinitialize renderer with new config
  if (canvasRenderer) {
    canvasRenderer.config = state.config;
    canvasRenderer._resize();
  } else {
    initRenderer();
  }

  drawInitialGrid();
  showToast('Config loaded from server', 'cyan');
}

function onReelReveal(msg) {
  // Individual reel reveal — update grid progressively if desired
  // For now we handle full spin_result for the final grid
}

function onSpinResult(msg) {
  state.lastSpinResult = msg;

  const {
    grid            = [],
    win_lines       = [],
    base_win        = 0,
    total_win       = 0,
    scatter_count   = 0,
    xways_reels     = [],
    locked_reels    = [4, 5],
    newly_unlocked  = [],
    bonus           = null,
  } = msg;

  const totalPayout = total_win * state.currentBet;

  // Update session stats
  state.session.spins++;
  state.session.won += totalPayout;
  updateStatsBar();

  // Run spin animation → then show results
  if (canvasRenderer) {
    canvasRenderer.animateSpin(
      grid,
      { lockedReels: locked_reels, xwaysReels: xways_reels, newlyUnlocked: newly_unlocked },
      () => {
        // All reels stopped — show win
        state.grid       = grid;
        state.lockedReels = locked_reels;
        state.xwaysReels  = xways_reels;

        // Win glow
        if (win_lines.length > 0 && canvasRenderer) {
          canvasRenderer.highlightWins(win_lines, grid);
        }

        // Update win display
        animateWinCounter(totalPayout);
        updateWinLineChips(win_lines);

        // Bonus
        if (bonus) {
          setTimeout(() => showBonusModal(bonus), 600);
        }

        // Enable spinning again
        finishSpin();
      }
    );
  } else {
    // No renderer — just update state
    state.grid        = grid;
    state.lockedReels = locked_reels;
    state.xwaysReels  = xways_reels;
    animateWinCounter(totalPayout);
    finishSpin();
  }

  // Update unlock/lock state visuals
  if (newly_unlocked.length > 0) {
    showToast(`🔓 Reels unlocked: ${newly_unlocked.map(i => i + 1).join(', ')}`, 'gold');
  }
}

function onOptimizerUpdate(msg) {
  if (devDashboard) {
    devDashboard.update(msg);
  }
}

/* ─── Spin Logic ───────────────────────────────────────── */
function startSpin() {
  if (state.isSpinning) return;
  state.isSpinning = true;

  // Update session wagered
  state.session.wagered += state.currentBet;
  updateStatsBar();

  // Clear win display
  clearWinDisplay();

  // Update spin button state
  const spinBtn = document.getElementById('spin-btn');
  if (spinBtn) {
    spinBtn.disabled = true;
    spinBtn.classList.add('spinning');
    spinBtn.textContent = state.autoSpinEnabled ? 'AUTO' : '▶ SPINNING';
  }

  // Send spin to server
  const sent = wsClient && wsClient.send({ type: 'spin', bet: state.currentBet });

  if (!sent) {
    // Simulate a spin locally for demo / offline mode
    simulateLocalSpin();
  }
}

function finishSpin() {
  // Handle auto-spin
  if (state.autoSpinEnabled && state.autoSpinsLeft > 0) {
    state.autoSpinsLeft--;
    updateAutoSpinCounter();

    if (state.autoSpinsLeft === 0) {
      state.autoSpinEnabled = false;
      updateAutoSpinButton();
      showToast('Auto-spin complete', 'cyan');
    }

    // Schedule next spin
    state.isSpinning = false;
    restoreSpinButton();

    if (state.autoSpinsLeft > 0 || (state.autoSpinsLeft === 0 && state.autoSpinEnabled)) {
      setTimeout(startSpin, 800);
      return;
    }
  }

  state.isSpinning = false;
  restoreSpinButton();
}

function restoreSpinButton() {
  const spinBtn = document.getElementById('spin-btn');
  if (!spinBtn) return;
  spinBtn.disabled  = false;
  spinBtn.classList.remove('spinning');
  spinBtn.textContent = state.autoSpinEnabled ? '▶ AUTO' : '▶ SPIN';
}

/* ─── Local spin simulation (offline/demo mode) ─────────── */
function simulateLocalSpin() {
  const { num_reels, reel_rows, locked_reels } = state.config;
  const grid      = [];
  const win_lines = [];

  for (let r = 0; r < num_reels; r++) {
    const rows = reel_rows[r] || 3;
    const reel = [];
    for (let row = 0; row < rows; row++) {
      reel.push(Math.floor(Math.random() * 9));
    }
    grid.push(reel);
  }

  // Occasionally simulate a small win
  const hasWin = Math.random() < 0.35;
  if (hasWin) {
    win_lines.push({
      symbol:     grid[0][0],
      reel_count: 3 + Math.floor(Math.random() * 3),
      ways:       Math.pow(3, 2 + Math.floor(Math.random() * 2)),
      total_pay:  (Math.random() * 5 + 0.5).toFixed(2),
    });
  }

  const total_win = win_lines.reduce((s, wl) => s + parseFloat(wl.total_pay), 0);

  // Check scatter count to simulate unlock
  const scatterCount = grid.flat().filter(s => s === 1).length;
  const newlyUnlocked = scatterCount >= 3 && state.lockedReels.length > 0
    ? [state.lockedReels[0]]
    : [];

  onSpinResult({
    grid,
    win_lines,
    base_win:       total_win,
    total_win,
    scatter_count:  scatterCount,
    xways_reels:    [],
    locked_reels:   newlyUnlocked.length > 0
      ? state.lockedReels.filter(r => !newlyUnlocked.includes(r))
      : state.lockedReels,
    newly_unlocked: newlyUnlocked,
    bonus:          null,
  });
}

/* ─── Win Display ──────────────────────────────────────── */
function clearWinDisplay() {
  const el = document.getElementById('win-amount');
  if (el) { el.textContent = '0.00'; el.className = ''; }
  const panel = document.getElementById('win-lines-panel');
  if (panel) panel.classList.remove('visible');
  const list = document.getElementById('win-lines-list');
  if (list) list.innerHTML = '';
  const summary = document.getElementById('win-lines-summary');
  if (summary) summary.textContent = '';
}

function animateWinCounter(targetAmount) {
  const el = document.getElementById('win-amount');
  if (!el) return;

  // Classify win tier
  let tier = '';
  if (targetAmount <= 0)          tier = '';
  else if (targetAmount < 2)      tier = 'win-small';
  else if (targetAmount < 10)     tier = 'win-medium';
  else if (targetAmount < 50)     tier = 'win-big';
  else                            tier = 'win-mega';

  el.className = tier;

  if (targetAmount <= 0) {
    el.textContent = '0.00';
    return;
  }

  // Count-up animation
  const duration = Math.min(1200, 400 + targetAmount * 30);
  const startTime = performance.now();
  const startVal  = 0;

  function tick(now) {
    const t   = Math.min((now - startTime) / duration, 1);
    const eased = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t; // ease-in-out-quad
    const val = startVal + (targetAmount - startVal) * eased;
    el.textContent = val.toFixed(2);
    if (t < 1) requestAnimationFrame(tick);
    else el.textContent = targetAmount.toFixed(2);
  }

  requestAnimationFrame(tick);

  // Summary line
  const summary = document.getElementById('win-lines-summary');
  if (summary && targetAmount > 0) {
    summary.textContent = `+${targetAmount.toFixed(2)} credits`;
  }
}

function updateWinLineChips(winLines) {
  const list = document.getElementById('win-lines-list');
  const panel = document.getElementById('win-lines-panel');
  if (!list || !panel) return;

  list.innerHTML = '';
  if (!winLines || winLines.length === 0) {
    panel.classList.remove('visible');
    return;
  }

  panel.classList.add('visible');

  winLines.forEach(wl => {
    const symName  = ['WILD','SCATTER','XWAYS','A','B','C','D','E','F'][wl.symbol] || '?';
    const color    = (state.config.symbol_colors || {})[symName] || '#888888';
    const chip     = document.createElement('div');
    chip.className = 'win-line-chip';
    chip.innerHTML = `
      <span class="chip-symbol" style="background:${color}20;border:1px solid ${color};"></span>
      <span>${symName} ×${wl.reel_count} — ${parseFloat(wl.total_pay).toFixed(2)}</span>
    `;
    chip.style.borderColor = color + '55';
    chip.style.color       = color;
    chip.style.background  = color + '12';
    list.appendChild(chip);
  });
}

/* ─── Bonus Modal ──────────────────────────────────────── */
function showBonusModal(bonus) {
  const overlay     = document.getElementById('bonus-overlay');
  const tierBadge   = document.getElementById('bonus-tier-badge');
  const title       = document.getElementById('bonus-title');
  const winAmountEl = document.getElementById('bonus-win-amount');
  const descEl      = document.getElementById('bonus-description');

  if (!overlay) return;

  const tier = bonus.tier || 'common';
  if (tierBadge) {
    tierBadge.textContent = tier.replace('_', ' ').toUpperCase();
    tierBadge.className   = `tier-${tier}`;
  }
  if (title)       title.textContent      = '🎰 BONUS!';
  if (winAmountEl) winAmountEl.textContent = `+${(bonus.win || 0).toFixed(2)}`;
  if (descEl)      descEl.textContent     = bonus.description || 'You triggered a bonus round!';

  overlay.classList.add('visible');

  // Auto-dismiss after 3s
  setTimeout(() => hideBonusModal(), 3000);
}

function hideBonusModal() {
  const overlay = document.getElementById('bonus-overlay');
  if (overlay) overlay.classList.remove('visible');
}

/* ─── Stats Bar ────────────────────────────────────────── */
function updateStatsBar() {
  const { spins, wagered, won } = state.session;
  const rtp = wagered > 0 ? (won / wagered) * 100 : 0;

  setStatValue('stat-spins',   spins.toString());
  setStatValue('stat-wagered', wagered.toFixed(2));
  setStatValue('stat-won',     won.toFixed(2));
  setStatValue('stat-rtp',     rtp.toFixed(1) + '%');

  const wonEl = document.getElementById('stat-won');
  if (wonEl) {
    wonEl.className = 'stat-value ' + (won >= wagered ? 'positive' : 'negative');
  }
  const rtpEl = document.getElementById('stat-rtp');
  if (rtpEl) {
    rtpEl.className = 'stat-value ' + (rtp >= 96 ? 'positive' : rtp < 80 ? 'negative' : '');
  }
}

function setStatValue(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

/* ─── Initial Grid ─────────────────────────────────────── */
function drawInitialGrid() {
  const { num_reels, reel_rows } = state.config;
  const grid = [];
  for (let r = 0; r < num_reels; r++) {
    const reel = [];
    const rows = reel_rows[r] || 3;
    for (let row = 0; row < rows; row++) {
      reel.push(Math.floor(Math.random() * 9));
    }
    grid.push(reel);
  }
  state.grid = grid;

  if (canvasRenderer) {
    canvasRenderer.drawGrid(grid, state.lockedReels, state.xwaysReels, []);
  }
}

/* ─── Bet Controls ─────────────────────────────────────── */
function setBet(amount) {
  state.currentBet = Math.max(0.1, parseFloat(amount.toFixed(2)));
  updateBetDisplay();
  wsClient && wsClient.send({ type: 'set_bet', bet: state.currentBet });
}

function updateBetDisplay() {
  const el = document.getElementById('bet-display');
  if (el) el.textContent = state.currentBet.toFixed(2);

  // Update preset buttons
  document.querySelectorAll('.bet-preset-btn').forEach(btn => {
    const val = parseFloat(btn.dataset.amount);
    btn.classList.toggle('active', Math.abs(val - state.currentBet) < 0.001);
  });
}

/* ─── Auto Spin ────────────────────────────────────────── */
function toggleAutoSpin() {
  state.autoSpinEnabled = !state.autoSpinEnabled;

  if (state.autoSpinEnabled) {
    state.autoSpinsLeft = state.autoSpinsTotal;
    updateAutoSpinCounter();
  } else {
    state.autoSpinsLeft = 0;
  }

  updateAutoSpinButton();

  if (state.autoSpinEnabled && !state.isSpinning) {
    startSpin();
  }
}

function updateAutoSpinButton() {
  const btn     = document.getElementById('autospin-toggle');
  const spinBtn = document.getElementById('spin-btn');
  const counter = document.getElementById('autospin-remaining');

  if (btn)    btn.classList.toggle('active', state.autoSpinEnabled);
  if (spinBtn && state.autoSpinEnabled) {
    spinBtn.textContent = '▶ AUTO';
  } else if (spinBtn && !state.isSpinning) {
    spinBtn.textContent = '▶ SPIN';
  }

  if (counter) {
    counter.classList.toggle('visible', state.autoSpinEnabled && state.autoSpinsLeft > 0);
    counter.textContent = state.autoSpinsLeft;
  }
}

function updateAutoSpinCounter() {
  const counter = document.getElementById('autospin-remaining');
  if (counter && state.autoSpinEnabled) {
    counter.textContent = state.autoSpinsLeft;
    counter.classList.toggle('visible', state.autoSpinsLeft > 0);
  }
}

/* ─── Toast ────────────────────────────────────────────── */
function showToast(message, color = 'white') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const colors = {
    cyan:   'rgba(0,255,204,0.8)',
    red:    'rgba(255,51,51,0.8)',
    gold:   'rgba(255,215,0,0.8)',
    orange: 'rgba(255,136,0,0.8)',
    white:  'rgba(255,255,255,0.8)',
  };

  const toast   = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  toast.style.borderColor  = colors[color] || colors.white;
  toast.style.color        = colors[color] || colors.white;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-out');
    setTimeout(() => toast.remove(), 300);
  }, 2500);
}

/* ─── UI Bindings ──────────────────────────────────────── */
function initUI() {
  // Spin button
  document.getElementById('spin-btn')?.addEventListener('click', () => {
    if (!state.isSpinning) startSpin();
  });

  // Bet -/+
  document.getElementById('bet-minus')?.addEventListener('click', () => {
    const presets = BET_PRESETS;
    const idx = presets.findIndex(p => p >= state.currentBet);
    const nextIdx = Math.max(0, (idx === -1 ? presets.length : idx) - 1);
    setBet(presets[nextIdx]);
  });

  document.getElementById('bet-plus')?.addEventListener('click', () => {
    const presets = BET_PRESETS;
    const idx = presets.findIndex(p => p > state.currentBet);
    setBet(presets[idx === -1 ? presets.length - 1 : Math.min(idx, presets.length - 1)]);
  });

  // Bet preset buttons
  document.querySelectorAll('.bet-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      setBet(parseFloat(btn.dataset.amount));
    });
  });

  // Auto-spin toggle
  document.getElementById('autospin-toggle')?.addEventListener('click', toggleAutoSpin);

  // Auto-spin count select
  document.getElementById('autospin-count-select')?.addEventListener('change', (e) => {
    state.autoSpinsTotal = parseInt(e.target.value);
    if (state.autoSpinEnabled) {
      state.autoSpinsLeft = state.autoSpinsTotal;
      updateAutoSpinCounter();
    }
  });

  // Reset locks button
  document.getElementById('reset-locks-btn')?.addEventListener('click', () => {
    wsClient && wsClient.send({ type: 'reset_locks' });
    state.lockedReels = state.config.locked_reels || [4, 5];
    canvasRenderer && canvasRenderer.drawGrid(
      state.grid, state.lockedReels, state.xwaysReels, []
    );
    showToast('Reels reset to locked', 'gold');
  });

  // Dev dashboard toggle
  document.getElementById('dev-toggle-btn')?.addEventListener('click', () => {
    if (!devDashboard) {
      devDashboard = new DevDashboard('dev-dashboard');
    }
    devDashboard.toggle();
  });

  // Bonus close
  document.getElementById('bonus-close-btn')?.addEventListener('click', hideBonusModal);
  document.getElementById('bonus-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'bonus-overlay') hideBonusModal();
  });

  // Optimizer buttons
  document.getElementById('opt-start-btn')?.addEventListener('click', () => {
    wsClient && wsClient.send({ type: 'optimizer_start' });
    showToast('Optimizer started', 'cyan');
  });

  document.getElementById('opt-stop-btn')?.addEventListener('click', () => {
    wsClient && wsClient.send({ type: 'optimizer_stop' });
    showToast('Optimizer stopped', 'red');
  });

  // Keyboard shortcut: Space = Spin
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !state.isSpinning && e.target.tagName !== 'INPUT') {
      e.preventDefault();
      startSpin();
    }
  });

  // Initial bet display
  updateBetDisplay();
  updateStatsBar();

  // Init DevDashboard eagerly so charts are ready
  devDashboard = new DevDashboard('dev-dashboard');
}
