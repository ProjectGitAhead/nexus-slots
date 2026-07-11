/**
 * CanvasRenderer — HTML5 Canvas renderer for NEXUS SLOTS
 * Handles grid drawing, spin animation, win highlights,
 * lock overlays, xWays effects, and unlock animations.
 */
class CanvasRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} config  – { num_reels, reel_rows, symbol_colors, symbol_emojis }
   */
  constructor(canvas, config) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.config = config;

    // Layout constants
    this.CELL_PAD   = 6;
    this.CELL_RADIUS = 10;
    this.REEL_GAP   = 8;
    this.HEADER_H   = 0;

    // Symbol name lookup
    this.SYMBOL_NAMES = ['WILD', 'SCATTER', 'XWAYS', 'A', 'B', 'C', 'D', 'E', 'F'];

    // Runtime state
    this._isSpinning    = false;
    this._spinPhase     = {};   // reelIdx → 'spinning' | 'stopping' | 'stopped'
    this._spinOffsets   = [];   // current vertical scroll offsets per reel
    this._lockedReels   = new Set(config.locked_reels || []);
    this._xwaysReels    = new Set();
    this._highlightCells = []; // [{reel, row}]
    this._winGlow       = 0;   // 0..1
    this._unlockingReels = new Set();
    this._unlockProgress = {}; // reelIdx → 0..1
    this._particles     = []; // for unlock effects
    this._thunkReels    = {}; // reelIdx → flash α 0..1
    this._currentGrid   = null;
    this._rafId         = null;

    this._resize();
    window.addEventListener('resize', () => this._resize());
  }

  // ── Public API ──────────────────────────────────────────

  /**
   * Draw the grid statically (no animation).
   * @param {number[][]} grid       – [reel][row] symbol ids
   * @param {number[]}   lockedReels
   * @param {number[]}   xwaysReels
   * @param {Array}      highlightCells – [{reel, row}]
   */
  drawGrid(grid, lockedReels = [], xwaysReels = [], highlightCells = []) {
    this._currentGrid    = grid;
    this._lockedReels    = new Set(lockedReels);
    this._xwaysReels     = new Set(xwaysReels);
    this._highlightCells = highlightCells;

    if (!this._rafId) {
      this._startRenderLoop();
    }
  }

  /**
   * Animate a full spin.
   * @param {number[][]} finalGrid
   * @param {object}     options  – { lockedReels, xwaysReels, newlyUnlocked }
   * @param {function}   onComplete
   */
  animateSpin(finalGrid, options = {}, onComplete) {
    if (this._isSpinning) return;
    this._isSpinning    = true;
    this._currentGrid   = finalGrid;
    this._highlightCells = [];
    this._winGlow       = 0;

    const numReels = this.config.num_reels;
    this._spinOffsets = new Array(numReels).fill(0);

    // Mark all reels as spinning
    for (let r = 0; r < numReels; r++) {
      this._spinPhase[r] = 'spinning';
    }

    if (!this._rafId) this._startRenderLoop();

    // Spin at least 0.8s, then stop reels sequentially 150ms apart
    const spinDuration = 800;
    const stopInterval = 150;

    for (let r = 0; r < numReels; r++) {
      setTimeout(() => {
        this._spinPhase[r] = 'stopping';
        // Flash effect
        this._thunkReels[r] = 1.0;

        // After a brief settle delay, mark stopped
        setTimeout(() => {
          this._spinPhase[r] = 'stopped';

          // Check if this was the last reel
          const allStopped = Object.values(this._spinPhase).every(p => p === 'stopped');
          if (allStopped) {
            this._isSpinning = false;
            this._spinOffsets = [];

            // Handle newly unlocked reels
            const newlyUnlocked = options.newlyUnlocked || [];
            if (newlyUnlocked.length > 0) {
              setTimeout(() => {
                this.animateUnlock(newlyUnlocked, () => {
                  this._lockedReels = new Set(options.lockedReels || []);
                  this._xwaysReels  = new Set(options.xwaysReels || []);
                  if (onComplete) onComplete();
                });
              }, 200);
            } else {
              this._lockedReels = new Set(options.lockedReels || []);
              this._xwaysReels  = new Set(options.xwaysReels || []);
              if (onComplete) onComplete();
            }
          }
        }, 120);
      }, spinDuration + r * stopInterval);
    }
  }

  /**
   * Play golden particle sweep unlock animation.
   * @param {number[]}  reelIndices
   * @param {function}  onComplete
   */
  animateUnlock(reelIndices, onComplete) {
    reelIndices.forEach(r => {
      this._unlockingReels.add(r);
      this._unlockProgress[r] = 0;
    });

    // Spawn particles for each reel
    reelIndices.forEach(r => {
      const layout = this._getReelLayout(r);
      this._spawnUnlockParticles(layout.x, layout.y, layout.w, layout.h);
    });

    const startTime = performance.now();
    const duration  = 1200;

    const tick = (now) => {
      const t = Math.min((now - startTime) / duration, 1);

      reelIndices.forEach(r => {
        this._unlockProgress[r] = t;
      });

      if (t < 1) {
        requestAnimationFrame(tick);
      } else {
        reelIndices.forEach(r => {
          this._unlockingReels.delete(r);
          delete this._unlockProgress[r];
        });
        this._particles = this._particles.filter(p => !reelIndices.includes(p.reel));
        if (onComplete) onComplete();
      }
    };

    requestAnimationFrame(tick);
  }

  /**
   * Highlight winning cells with golden glow.
   * @param {Array} winLines – [{ symbol, reel_count, ways, total_pay }]
   * @param {number[][]} grid
   */
  highlightWins(winLines, grid) {
    if (!winLines || winLines.length === 0) return;

    // Build highlighted cells from win lines
    // Since we don't have exact cell coordinates from protocol,
    // highlight all cells on reels that contributed to wins
    const highlightSet = [];
    winLines.forEach(wl => {
      const reelCount = wl.reel_count || 0;
      for (let r = 0; r < reelCount; r++) {
        const rows = this.config.reel_rows[r] || 3;
        for (let row = 0; row < rows; row++) {
          if (grid && grid[r] && grid[r][row] === wl.symbol) {
            // Check not already added
            if (!highlightSet.find(c => c.reel === r && c.row === row)) {
              highlightSet.push({ reel: r, row, symbol: wl.symbol });
            }
          }
        }
      }
    });

    this._highlightCells = highlightSet;

    // Animate glow
    const startTime = performance.now();
    const duration  = 1200;

    const pulse = (now) => {
      const t   = (now - startTime) / duration;
      const cyc = Math.sin(t * Math.PI * 3); // 3 pulses
      this._winGlow = Math.max(0, cyc);

      if (t < 1) {
        requestAnimationFrame(pulse);
      } else {
        this._winGlow = 0;
      }
    };

    requestAnimationFrame(pulse);
  }

  /**
   * Draw padlock overlay on a reel.
   * (called internally by render; exposed for external calls)
   * @param {number} reelIndex
   */
  drawLockOverlay(reelIndex) {
    // Handled internally in _renderFrame
  }

  // ── Private – Layout Helpers ────────────────────────────

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    const container = this.canvas.parentElement;
    const containerW = container ? container.clientWidth : 900;

    const numReels   = this.config.num_reels || 6;
    const maxRows    = Math.max(...(this.config.reel_rows || [3,3,4,4,5,5]));
    const cellSize   = Math.floor((containerW - this.REEL_GAP * (numReels - 1) - this.CELL_PAD * 2) / numReels);
    const cellH      = Math.round(cellSize * 0.82);

    this._cellSize = cellSize;
    this._cellH    = cellH;

    const totalW = numReels * cellSize + (numReels - 1) * this.REEL_GAP + this.CELL_PAD * 2;
    const totalH = maxRows * cellH + (maxRows - 1) * this.CELL_PAD + this.CELL_PAD * 2 + this.HEADER_H;

    this.canvas.style.width  = totalW + 'px';
    this.canvas.style.height = totalH + 'px';
    this.canvas.width  = totalW * dpr;
    this.canvas.height = totalH * dpr;
    this.ctx.scale(dpr, dpr);

    this._totalW = totalW;
    this._totalH = totalH;

    // Re-render current state
    if (this._currentGrid) {
      this._renderFrame();
    }
  }

  _getCellRect(reelIdx, rowIdx) {
    const numRows = this.config.reel_rows[reelIdx] || 3;
    const maxRows = Math.max(...(this.config.reel_rows || [3,3,4,4,5,5]));
    const x = this.CELL_PAD + reelIdx * (this._cellSize + this.REEL_GAP);
    // Center reels vertically based on their row count
    const totalH   = this._totalH - this.HEADER_H;
    const reelH    = numRows * this._cellH + (numRows - 1) * this.CELL_PAD;
    const offsetY  = this.HEADER_H + (totalH - reelH) / 2;
    const y = offsetY + rowIdx * (this._cellH + this.CELL_PAD);
    return { x, y, w: this._cellSize, h: this._cellH };
  }

  _getReelLayout(reelIdx) {
    const numRows  = this.config.reel_rows[reelIdx] || 3;
    const maxRows  = Math.max(...(this.config.reel_rows || [3,3,4,4,5,5]));
    const x        = this.CELL_PAD + reelIdx * (this._cellSize + this.REEL_GAP);
    const totalH   = this._totalH - this.HEADER_H;
    const reelH    = numRows * this._cellH + (numRows - 1) * this.CELL_PAD;
    const y        = this.HEADER_H + (totalH - reelH) / 2;
    const w        = this._cellSize;
    const h        = reelH;
    return { x, y, w, h, numRows };
  }

  // ── Private – Render Loop ───────────────────────────────

  _startRenderLoop() {
    const loop = (ts) => {
      this._renderFrame(ts);

      // Age thunk flashes
      for (const r in this._thunkReels) {
        this._thunkReels[r] -= 0.05;
        if (this._thunkReels[r] <= 0) delete this._thunkReels[r];
      }

      // Advance spin scroll offsets
      if (this._isSpinning) {
        for (let r = 0; r < this.config.num_reels; r++) {
          if (this._spinPhase[r] === 'spinning') {
            this._spinOffsets[r] = (this._spinOffsets[r] + 14) % (this._cellH + this.CELL_PAD);
          } else if (this._spinPhase[r] === 'stopping') {
            const snap = this._spinOffsets[r];
            this._spinOffsets[r] = snap * 0.72; // ease to 0
          }
        }
      }

      // Advance particles
      this._tickParticles();

      this._rafId = requestAnimationFrame(loop);
    };

    this._rafId = requestAnimationFrame(loop);
  }

  _renderFrame(ts) {
    const ctx = this.ctx;
    const W   = this._totalW;
    const H   = this._totalH;

    // Background
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(10,10,26,0.0)';
    ctx.fillRect(0, 0, W, H);

    const numReels = this.config.num_reels;
    const grid     = this._currentGrid;

    for (let r = 0; r < numReels; r++) {
      const layout   = this._getReelLayout(r);
      const isLocked = this._lockedReels.has(r) && !this._unlockingReels.has(r);
      const isXways  = this._xwaysReels.has(r);
      const spinning = this._isSpinning && this._spinPhase[r] !== 'stopped';

      // Save clip context per reel
      ctx.save();
      ctx.beginPath();
      this._roundRect(ctx, layout.x - 2, layout.y - 2, layout.w + 4, layout.h + 4, this.CELL_RADIUS + 2);
      ctx.clip();

      if (spinning) {
        this._drawSpinningReel(ctx, r, layout);
      } else {
        this._drawStaticReel(ctx, r, layout, grid, isLocked, isXways);
      }

      ctx.restore();

      // Thunk flash overlay
      if (this._thunkReels[r] > 0) {
        ctx.save();
        ctx.globalAlpha = this._thunkReels[r] * 0.6;
        ctx.fillStyle   = '#ffffff';
        ctx.beginPath();
        this._roundRect(ctx, layout.x, layout.y, layout.w, layout.h, this.CELL_RADIUS);
        ctx.fill();
        ctx.restore();
      }

      // xWays cyan border
      if (isXways) {
        ctx.save();
        const cyc = (Math.sin((ts || 0) / 300) + 1) / 2;
        ctx.strokeStyle = `rgba(0,255,204,${0.6 + cyc * 0.4})`;
        ctx.lineWidth   = 2.5;
        ctx.shadowColor = '#00FFCC';
        ctx.shadowBlur  = 12 + cyc * 8;
        ctx.beginPath();
        this._roundRect(ctx, layout.x - 2, layout.y - 2, layout.w + 4, layout.h + 4, this.CELL_RADIUS + 2);
        ctx.stroke();
        ctx.restore();
      }

      // Unlock shimmer animation
      if (this._unlockingReels.has(r)) {
        this._drawUnlockEffect(ctx, r, layout, ts);
      }

      // Lock overlay (on top of everything)
      if (isLocked) {
        this._drawLockOverlayInternal(ctx, layout, ts);
      }
    }

    // Draw particles
    this._drawParticles(ctx);
  }

  // ── Private – Reel Drawing ──────────────────────────────

  _drawStaticReel(ctx, reelIdx, layout, grid, isLocked, isXways) {
    const reel    = grid ? (grid[reelIdx] || []) : [];
    const numRows = layout.numRows;

    for (let row = 0; row < numRows; row++) {
      const symId  = reel[row] !== undefined ? reel[row] : -1;
      const rect   = this._getCellRect(reelIdx, row);
      const isHL   = this._highlightCells.find(c => c.reel === reelIdx && c.row === row);
      const isXWC  = isXways; // all cells highlighted for xWays reel

      this._drawSymbolCell(ctx, rect, symId, isLocked, !!(isHL || isXWC));
    }
  }

  _drawSpinningReel(ctx, reelIdx, layout) {
    const offset  = this._spinOffsets[reelIdx] || 0;
    const numRows = layout.numRows + 2; // draw extra rows for scroll illusion
    const cellH   = this._cellH + this.CELL_PAD;

    ctx.save();
    ctx.filter = 'blur(3px)';

    for (let row = -1; row < numRows; row++) {
      const y  = layout.y + row * cellH + offset - cellH;
      const x  = layout.x;
      const w  = layout.w;
      const h  = this._cellH;

      // Random symbol for spin effect
      const symId = Math.floor(Math.random() * 9);
      const rect  = { x, y, w, h };
      this._drawSymbolCell(ctx, rect, symId, false, false, 0.65);
    }

    ctx.restore();
  }

  _drawSymbolCell(ctx, rect, symId, dimmed = false, highlighted = false, alphaOverride = null) {
    const { x, y, w, h } = rect;
    const symName  = this.SYMBOL_NAMES[symId] || 'F';
    const rawColor = (this.config.symbol_colors || {})[symName] || '#888888';
    const emoji    = (this.config.symbol_emojis || {})[symName] || symName;
    const alpha    = alphaOverride !== null ? alphaOverride : (dimmed ? 0.35 : 1.0);

    ctx.save();
    ctx.globalAlpha = alpha;

    // Cell background gradient
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    const baseColor = this._hexToRGBA(rawColor, 0.18);
    const glowColor = this._hexToRGBA(rawColor, 0.35);
    grad.addColorStop(0, 'rgba(20,20,45,0.8)');
    grad.addColorStop(0.4, baseColor);
    grad.addColorStop(1, glowColor);

    // Cell fill
    ctx.fillStyle = grad;
    ctx.beginPath();
    this._roundRect(ctx, x, y, w, h, this.CELL_RADIUS);
    ctx.fill();

    // Border
    ctx.strokeStyle = this._hexToRGBA(rawColor, highlighted ? 0.85 : 0.3);
    ctx.lineWidth   = highlighted ? 2 : 1;
    ctx.beginPath();
    this._roundRect(ctx, x, y, w, h, this.CELL_RADIUS);
    ctx.stroke();

    // Win glow
    if (highlighted && this._winGlow > 0) {
      ctx.shadowColor = '#FFD700';
      ctx.shadowBlur  = 20 * this._winGlow;
      ctx.strokeStyle = `rgba(255,215,0,${this._winGlow * 0.9})`;
      ctx.lineWidth   = 2.5;
      ctx.beginPath();
      this._roundRect(ctx, x + 1, y + 1, w - 2, h - 2, this.CELL_RADIUS - 1);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // Symbol text
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    const fontSize   = Math.floor(w * 0.38);
    ctx.font         = `700 ${fontSize}px 'Outfit', sans-serif`;
    ctx.fillStyle    = rawColor;
    ctx.shadowColor  = rawColor;
    ctx.shadowBlur   = highlighted ? 12 : 6;

    const labelText = emoji.length <= 2 ? emoji : symName.charAt(0);
    ctx.fillText(labelText, x + w / 2, y + h / 2);

    // Small symbol name label at bottom
    if (w > 60) {
      ctx.font      = `500 ${Math.floor(w * 0.14)}px 'Inter', sans-serif`;
      ctx.fillStyle = this._hexToRGBA(rawColor, 0.55);
      ctx.shadowBlur = 0;
      ctx.fillText(symName, x + w / 2, y + h - 8);
    }

    ctx.restore();
  }

  // ── Private – Lock Overlay ──────────────────────────────

  _drawLockOverlayInternal(ctx, layout, ts) {
    const { x, y, w, h } = layout;

    ctx.save();

    // Dim overlay
    ctx.fillStyle = 'rgba(5,5,18,0.72)';
    ctx.beginPath();
    this._roundRect(ctx, x, y, w, h, this.CELL_RADIUS);
    ctx.fill();

    // Subtle breathing gold border
    const cyc = ts ? (Math.sin(ts / 800) + 1) / 2 : 0.5;
    ctx.strokeStyle = `rgba(255,215,0,${0.3 + cyc * 0.2})`;
    ctx.lineWidth   = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    this._roundRect(ctx, x + 1, y + 1, w - 2, h - 2, this.CELL_RADIUS);
    ctx.stroke();
    ctx.setLineDash([]);

    // Padlock icon (drawn with canvas paths)
    const cx = x + w / 2;
    const cy = y + h / 2;
    const scale = Math.min(w, h) * 0.18;

    ctx.fillStyle   = `rgba(255,215,0,${0.7 + cyc * 0.3})`;
    ctx.shadowColor = '#FFD700';
    ctx.shadowBlur  = 12 + cyc * 8;

    // Lock body
    ctx.beginPath();
    this._roundRect(ctx, cx - scale * 0.7, cy - scale * 0.2, scale * 1.4, scale * 1.2, scale * 0.15);
    ctx.fill();

    // Lock shackle
    ctx.strokeStyle = `rgba(255,215,0,${0.7 + cyc * 0.3})`;
    ctx.lineWidth   = scale * 0.25;
    ctx.lineCap     = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy - scale * 0.2, scale * 0.52, Math.PI, 0);
    ctx.stroke();

    // Keyhole
    ctx.fillStyle = 'rgba(5,5,18,0.85)';
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(cx, cy + scale * 0.28, scale * 0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - scale * 0.1, cy + scale * 0.28);
    ctx.lineTo(cx + scale * 0.1, cy + scale * 0.28);
    ctx.lineTo(cx + scale * 0.08, cy + scale * 0.72);
    ctx.lineTo(cx - scale * 0.08, cy + scale * 0.72);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  // ── Private – Unlock Animation ──────────────────────────

  _drawUnlockEffect(ctx, reelIdx, layout, ts) {
    const { x, y, w, h } = layout;
    const t = this._unlockProgress[reelIdx] || 0;

    ctx.save();

    // Golden shimmer sweep (left-to-right)
    const sweepX = x - w * 0.2 + (w * 1.4) * t;
    const sweepGrad = ctx.createLinearGradient(sweepX - 40, y, sweepX + 40, y);
    sweepGrad.addColorStop(0,   'rgba(255,215,0,0)');
    sweepGrad.addColorStop(0.5, 'rgba(255,215,0,0.6)');
    sweepGrad.addColorStop(1,   'rgba(255,215,0,0)');

    ctx.fillStyle = sweepGrad;
    ctx.beginPath();
    this._roundRect(ctx, x, y, w, h, this.CELL_RADIUS);
    ctx.fill();

    // Border glow
    const glow = Math.sin(t * Math.PI);
    ctx.strokeStyle = `rgba(255,215,0,${glow})`;
    ctx.lineWidth   = 3;
    ctx.shadowColor = '#FFD700';
    ctx.shadowBlur  = 30 * glow;
    ctx.beginPath();
    this._roundRect(ctx, x, y, w, h, this.CELL_RADIUS);
    ctx.stroke();

    // Padlock spinning and fading out
    if (t < 0.7) {
      const lockAlpha = 1 - t / 0.7;
      const angle     = t * Math.PI * 4; // spin
      const cx        = x + w / 2;
      const cy        = y + h / 2;
      const scale     = Math.min(w, h) * 0.18 * (1 + t * 0.3);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.translate(-cx, -cy);
      ctx.globalAlpha = lockAlpha;

      ctx.fillStyle   = '#FFD700';
      ctx.shadowColor = '#FFD700';
      ctx.shadowBlur  = 20;
      ctx.beginPath();
      this._roundRect(ctx, cx - scale * 0.7, cy - scale * 0.2, scale * 1.4, scale * 1.2, scale * 0.15);
      ctx.fill();

      ctx.strokeStyle = '#FFD700';
      ctx.lineWidth   = scale * 0.25;
      ctx.lineCap     = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy - scale * 0.2, scale * 0.52, Math.PI, 0);
      ctx.stroke();

      ctx.restore();
    }

    ctx.restore();
  }

  // ── Private – Particles ─────────────────────────────────

  _spawnUnlockParticles(x, y, w, h) {
    const count = 28;
    for (let i = 0; i < count; i++) {
      this._particles.push({
        x: x + Math.random() * w,
        y: y + Math.random() * h,
        vx: (Math.random() - 0.5) * 3.5,
        vy: -(Math.random() * 4 + 1.5),
        alpha: 1,
        size: Math.random() * 4 + 2,
        color: Math.random() > 0.5 ? '#FFD700' : '#FF8800',
        reel: -1,
      });
    }
  }

  _tickParticles() {
    this._particles = this._particles.filter(p => p.alpha > 0.02);
    for (const p of this._particles) {
      p.x     += p.vx;
      p.y     += p.vy;
      p.vy    += 0.12;   // gravity
      p.alpha -= 0.022;
    }
  }

  _drawParticles(ctx) {
    for (const p of this._particles) {
      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle   = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur  = 6;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // ── Private – Utilities ─────────────────────────────────

  _roundRect(ctx, x, y, w, h, r) {
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, r);
    } else {
      // Polyfill for older browsers
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }
  }

  _hexToRGBA(hex, alpha) {
    const r = parseInt(hex.slice(1,3), 16);
    const g = parseInt(hex.slice(3,5), 16);
    const b = parseInt(hex.slice(5,7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
}
