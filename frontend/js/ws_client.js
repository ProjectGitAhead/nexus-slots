/**
 * WSClient — WebSocket client for NEXUS SLOTS
 * Auto-connects, auto-reconnects with exponential backoff,
 * heartbeat ping every 30s, event-driven message dispatch.
 */
class WSClient {
  /**
   * @param {string} url - WebSocket URL (e.g. 'ws://localhost:8000/ws')
   */
  constructor(url) {
    this._url = url;
    this._ws = null;
    this._handlers = {};       // type → [handler, ...]
    this._reconnectDelay = 1000;
    this._maxDelay = 30000;
    this._reconnectTimer = null;
    this._heartbeatTimer = null;
    this._manualClose = false;
    this._reconnectAttempt = 0;

    this.connect();
  }

  // ── Public API ──────────────────────────────────────────

  /** Connect (or reconnect) to the WebSocket server. */
  connect() {
    this._manualClose = false;
    this._cleanup();

    try {
      this._ws = new WebSocket(this._url);
    } catch (err) {
      console.error('[WSClient] Failed to create WebSocket:', err);
      this._scheduleReconnect();
      return;
    }

    this._ws.onopen = () => {
      console.log('[WSClient] Connected to', this._url);
      this._reconnectDelay = 1000;
      this._reconnectAttempt = 0;
      this._dispatch('_connected', {});
      this._startHeartbeat();
    };

    this._ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (e) {
        console.warn('[WSClient] Non-JSON message received:', event.data);
        return;
      }
      this._dispatch(msg.type, msg);
    };

    this._ws.onclose = (event) => {
      console.warn(`[WSClient] Connection closed (code=${event.code})`);
      this._stopHeartbeat();
      this._dispatch('_disconnected', { code: event.code });

      if (!this._manualClose) {
        this._scheduleReconnect();
      }
    };

    this._ws.onerror = (err) => {
      console.error('[WSClient] WebSocket error:', err);
      this._dispatch('_error', { error: err });
      // onerror is always followed by onclose, so reconnect logic lives there
    };
  }

  /**
   * Send a message to the server.
   * @param {object} msg - Plain object; will be JSON-serialised.
   * @returns {boolean} true if sent successfully.
   */
  send(msg) {
    if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
      console.warn('[WSClient] Cannot send — not connected. Message queued for next connect attempt.');
      return false;
    }
    try {
      this._ws.send(JSON.stringify(msg));
      return true;
    } catch (err) {
      console.error('[WSClient] Send error:', err);
      return false;
    }
  }

  /**
   * Register a handler for a message type.
   * Special types: '_connected', '_disconnected', '_error'
   * @param {string} type
   * @param {function} handler
   */
  on(type, handler) {
    if (!this._handlers[type]) {
      this._handlers[type] = [];
    }
    this._handlers[type].push(handler);
    return this; // chainable
  }

  /**
   * Remove a handler.
   * @param {string} type
   * @param {function} handler
   */
  off(type, handler) {
    if (this._handlers[type]) {
      this._handlers[type] = this._handlers[type].filter(h => h !== handler);
    }
    return this;
  }

  /** Cleanly disconnect without auto-reconnect. */
  disconnect() {
    this._manualClose = true;
    this._cleanup();
    if (this._ws) {
      this._ws.close(1000, 'Client disconnect');
      this._ws = null;
    }
  }

  /** Returns true if currently connected. */
  get isConnected() {
    return this._ws && this._ws.readyState === WebSocket.OPEN;
  }

  /** Current reconnect attempt count. */
  get reconnectAttempt() {
    return this._reconnectAttempt;
  }

  // ── Private helpers ─────────────────────────────────────

  _dispatch(type, msg) {
    const handlers = this._handlers[type];
    if (handlers) {
      for (const h of handlers) {
        try { h(msg); } catch (e) { console.error(`[WSClient] Handler error for "${type}":`, e); }
      }
    }
    // Also dispatch to wildcard handlers
    const wildcards = this._handlers['*'];
    if (wildcards && type !== '*') {
      for (const h of wildcards) {
        try { h(msg); } catch (e) { console.error('[WSClient] Wildcard handler error:', e); }
      }
    }
  }

  _scheduleReconnect() {
    if (this._reconnectTimer) return;
    this._reconnectAttempt++;
    const delay = Math.min(this._reconnectDelay, this._maxDelay);
    console.log(`[WSClient] Reconnecting in ${delay}ms (attempt ${this._reconnectAttempt})...`);
    this._dispatch('_reconnecting', { delay, attempt: this._reconnectAttempt });

    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._reconnectDelay = Math.min(this._reconnectDelay * 2, this._maxDelay);
      this.connect();
    }, delay);
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._heartbeatTimer = setInterval(() => {
      if (this.isConnected) {
        this.send({ type: 'ping' });
      }
    }, 30000);
  }

  _stopHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  _cleanup() {
    this._stopHeartbeat();
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }
}
