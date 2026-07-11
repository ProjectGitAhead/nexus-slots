/**
 * DevDashboard — Developer optimizer dashboard for NEXUS SLOTS
 * Requires Chart.js loaded from CDN before this file.
 */
class DevDashboard {
  /**
   * @param {string} containerId – ID of the dashboard container element
   */
  constructor(containerId) {
    this._container = document.getElementById(containerId);
    this._visible   = false;
    this._charts    = {};
    this._lastData  = null;

    // DOM references (populated in _cacheDom)
    this._dom = {};

    this._cacheDom();
    this._initCharts();
    this._bindClose();
  }

  // ── Public API ──────────────────────────────────────────

  show() {
    this._visible = true;
    this._container.classList.add('visible');
  }

  hide() {
    this._visible = false;
    this._container.classList.remove('visible');
  }

  toggle() {
    this._visible ? this.hide() : this.show();
  }

  /**
   * Update the dashboard with new optimizer data.
   * @param {object} data – optimizer_update message payload
   */
  update(data) {
    this._lastData = data;

    const {
      iteration     = 0,
      rtp           = 0,
      variance      = 0,
      rtp_error     = 0,
      stable_streak = 0,
      converged     = false,
      phase         = 'idle',
      history       = [],
      payout_curve,
      win_rate,
    } = data;

    // Phase badge
    const badge = this._dom.phaseBadge;
    if (badge) {
      badge.textContent = phase.toUpperCase();
      badge.className   = 'optimizer-phase-badge';
      if (phase === 'running') badge.classList.add('phase-running');
      if (phase === 'converged') badge.classList.add('phase-converged');
    }

    // Iteration + convergence
    if (this._dom.iterCounter) {
      this._dom.iterCounter.textContent = iteration.toLocaleString();
    }

    if (this._dom.convergedBadge) {
      this._dom.convergedBadge.style.display = converged ? 'inline-block' : 'none';
    }

    // RTP gauge
    const rtpPct = Math.min(rtp * 100, 110);
    if (this._dom.rtpGaugeFill) {
      // Map 90-110% RTP to 0-100% bar
      const fillPct = Math.max(0, Math.min(100, ((rtpPct - 90) / 20) * 100));
      this._dom.rtpGaugeFill.style.width = fillPct + '%';
    }
    if (this._dom.rtpGaugeLabel) {
      this._dom.rtpGaugeLabel.textContent = (rtp * 100).toFixed(2) + '%';
      this._dom.rtpGaugeLabel.style.color =
        Math.abs(rtp - 0.96) < 0.005 ? 'var(--neon-cyan)' :
        rtp > 0.97 ? 'var(--neon-red)' : 'var(--neon-gold)';
    }

    // Variance value
    if (this._dom.varianceVal) {
      this._dom.varianceVal.textContent = variance.toFixed(1);
      this._dom.varianceVal.style.color =
        (variance >= 50 && variance <= 130) ? 'var(--neon-cyan)' : 'var(--neon-red)';
    }

    // Stable streak bar
    const streakPct = Math.min((stable_streak / 5) * 100, 100);
    if (this._dom.streakFill) {
      this._dom.streakFill.style.width = streakPct + '%';
    }
    if (this._dom.streakLabel) {
      this._dom.streakLabel.textContent = `${stable_streak} / 5 stable iterations`;
    }

    // RTP Error meter
    if (this._dom.rtpErrorVal) {
      const errPct = rtp_error * 100;
      this._dom.rtpErrorVal.textContent = (errPct >= 0 ? '+' : '') + errPct.toFixed(3) + '%';
      const isGood = Math.abs(errPct) < 0.5;
      this._dom.rtpErrorVal.style.color = isGood ? 'var(--neon-cyan)' : 'var(--neon-red)';
    }

    if (this._dom.rtpErrorFill && this._dom.rtpErrorTrack) {
      const errAbs   = Math.abs(rtp_error * 100);
      const maxErr   = 5;
      const fillPct  = Math.min((errAbs / maxErr) * 100, 100);
      const half     = 50;
      const fill     = this._dom.rtpErrorFill;
      const isPos    = rtp_error >= 0;

      if (isPos) {
        fill.style.left   = half + '%';
        fill.style.right  = '';
        fill.style.width  = (fillPct / 2) + '%';
        fill.style.background = 'linear-gradient(90deg, var(--neon-cyan), var(--neon-orange))';
      } else {
        fill.style.right  = half + '%';
        fill.style.left   = '';
        fill.style.width  = (fillPct / 2) + '%';
        fill.style.background = 'linear-gradient(270deg, var(--neon-red), var(--neon-orange))';
      }
    }

    // Win rate
    if (this._dom.winRateVal && win_rate !== undefined) {
      this._dom.winRateVal.textContent = (win_rate * 100).toFixed(2) + '%';
    }

    // Update charts
    this._updateRTPChart(history);
    this._updateVarianceChart(history);

    // Payout curve
    if (payout_curve) {
      this._updatePayoutBars(payout_curve);
    }
  }

  // ── Private – DOM ───────────────────────────────────────

  _cacheDom() {
    const g = id => document.getElementById(id);
    this._dom = {
      phaseBadge:      g('optimizer-phase-badge'),
      iterCounter:     g('dev-iter-counter'),
      convergedBadge:  g('dev-converged-badge'),
      rtpGaugeFill:    g('rtp-gauge-fill'),
      rtpGaugeLabel:   g('rtp-gauge-label'),
      varianceVal:     g('dev-variance-val'),
      streakFill:      g('stable-streak-fill'),
      streakLabel:     g('stable-streak-label'),
      rtpErrorFill:    g('rtp-error-fill'),
      rtpErrorTrack:   g('rtp-error-track'),
      rtpErrorVal:     g('rtp-error-value'),
      winRateVal:      g('dev-win-rate-val'),
      closeBtn:        g('dev-close-btn'),
    };
  }

  _bindClose() {
    if (this._dom.closeBtn) {
      this._dom.closeBtn.addEventListener('click', () => this.hide());
    }
  }

  // ── Private – Charts ────────────────────────────────────

  _initCharts() {
    // Wait until Chart.js is ready
    if (typeof Chart === 'undefined') {
      const check = setInterval(() => {
        if (typeof Chart !== 'undefined') {
          clearInterval(check);
          this._buildCharts();
        }
      }, 100);
    } else {
      this._buildCharts();
    }
  }

  _buildCharts() {
    Chart.defaults.color = '#8888aa';
    Chart.defaults.borderColor = 'rgba(255,255,255,0.06)';
    Chart.defaults.font.family = "'Inter', sans-serif";

    // ── RTP Chart ──
    const rtpCanvas = document.getElementById('rtp-chart');
    if (rtpCanvas) {
      this._charts.rtp = new Chart(rtpCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: [],
          datasets: [
            {
              label: 'RTP',
              data: [],
              borderColor: '#00FFCC',
              borderWidth: 2,
              backgroundColor: 'rgba(0,255,204,0.08)',
              fill: true,
              tension: 0.35,
              pointRadius: 0,
              pointHoverRadius: 4,
            },
            {
              label: 'Target (96%)',
              data: [],
              borderColor: 'rgba(255,215,0,0.6)',
              borderWidth: 1.5,
              borderDash: [6, 3],
              backgroundColor: 'transparent',
              fill: false,
              tension: 0,
              pointRadius: 0,
            },
          ],
        },
        options: {
          animation: { duration: 200 },
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              mode: 'index',
              intersect: false,
              backgroundColor: 'rgba(10,10,26,0.9)',
              borderColor: 'rgba(0,255,204,0.3)',
              borderWidth: 1,
              titleFont: { size: 11 },
              bodyFont: { size: 11 },
              callbacks: {
                label: (ctx) => ` ${ctx.dataset.label}: ${(ctx.parsed.y * 100).toFixed(3)}%`,
              },
            },
          },
          scales: {
            x: {
              display: true,
              grid: { color: 'rgba(255,255,255,0.04)' },
              ticks: { maxTicksLimit: 6, font: { size: 9 } },
            },
            y: {
              display: true,
              grid: { color: 'rgba(255,255,255,0.04)' },
              ticks: {
                maxTicksLimit: 5,
                font: { size: 9 },
                callback: (v) => (v * 100).toFixed(1) + '%',
              },
              min: 0.88,
              max: 1.04,
            },
          },
        },
      });
    }

    // ── Variance Chart ──
    const varCanvas = document.getElementById('variance-chart');
    if (varCanvas) {
      // Build target band annotation data
      this._charts.variance = new Chart(varCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: [],
          datasets: [
            {
              label: 'Variance',
              data: [],
              borderColor: '#9966FF',
              borderWidth: 2,
              backgroundColor: 'rgba(153,102,255,0.08)',
              fill: true,
              tension: 0.35,
              pointRadius: 0,
              pointHoverRadius: 4,
            },
            {
              label: 'Target Low (50)',
              data: [],
              borderColor: 'rgba(255,215,0,0.35)',
              borderWidth: 1,
              borderDash: [4, 3],
              backgroundColor: 'rgba(255,215,0,0.04)',
              fill: '+1',
              tension: 0,
              pointRadius: 0,
            },
            {
              label: 'Target High (130)',
              data: [],
              borderColor: 'rgba(255,215,0,0.35)',
              borderWidth: 1,
              borderDash: [4, 3],
              backgroundColor: 'transparent',
              fill: false,
              tension: 0,
              pointRadius: 0,
            },
          ],
        },
        options: {
          animation: { duration: 200 },
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              mode: 'index',
              intersect: false,
              backgroundColor: 'rgba(10,10,26,0.9)',
              borderColor: 'rgba(153,102,255,0.3)',
              borderWidth: 1,
              titleFont: { size: 11 },
              bodyFont: { size: 11 },
              filter: (item) => item.datasetIndex === 0,
              callbacks: {
                label: (ctx) => ` Variance: ${ctx.parsed.y.toFixed(1)}`,
              },
            },
          },
          scales: {
            x: {
              display: true,
              grid: { color: 'rgba(255,255,255,0.04)' },
              ticks: { maxTicksLimit: 6, font: { size: 9 } },
            },
            y: {
              display: true,
              grid: { color: 'rgba(255,255,255,0.04)' },
              ticks: { maxTicksLimit: 5, font: { size: 9 } },
              min: 0,
              max: 200,
            },
          },
        },
      });
    }
  }

  _updateRTPChart(history) {
    if (!this._charts.rtp) return;
    const last100 = history.slice(-100);
    const labels  = last100.map(h => h.iteration);
    const rtpData = last100.map(h => h.rtp || 0);
    const target  = last100.map(() => 0.96);

    const chart = this._charts.rtp;
    chart.data.labels              = labels;
    chart.data.datasets[0].data   = rtpData;
    chart.data.datasets[1].data   = target;
    chart.update('none');
  }

  _updateVarianceChart(history) {
    if (!this._charts.variance) return;
    const last100 = history.slice(-100);
    const labels  = last100.map(h => h.iteration);
    const varData = last100.map(h => h.variance || 0);
    const low     = last100.map(() => 50);
    const high    = last100.map(() => 130);

    const chart = this._charts.variance;
    chart.data.labels            = labels;
    chart.data.datasets[0].data = varData;
    chart.data.datasets[1].data = low;
    chart.data.datasets[2].data = high;
    chart.update('none');
  }

  _updatePayoutBars(payoutCurve) {
    const container = document.getElementById('payout-bars');
    if (!container) return;

    const entries = Object.entries(payoutCurve);
    if (entries.length === 0) return;

    const maxVal = Math.max(...entries.map(([,v]) => v), 0.001);

    container.innerHTML = '';
    entries.forEach(([label, val]) => {
      const bar   = document.createElement('div');
      bar.className = 'payout-bar';
      const pct   = (val / maxVal) * 100;
      bar.style.height = pct + '%';
      bar.title   = `${label}: ${(val * 100).toFixed(2)}%`;

      // Color by category
      if (label.includes('big') || parseFloat(label) > 10) {
        bar.style.background = 'linear-gradient(to top, rgba(255,51,51,0.7), rgba(255,51,51,0.2))';
      } else if (parseFloat(label) > 3) {
        bar.style.background = 'linear-gradient(to top, rgba(255,215,0,0.7), rgba(255,215,0,0.2))';
      }

      container.appendChild(bar);
    });
  }
}
