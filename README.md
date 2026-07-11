# Nexus Slots — Full-Stack Slot Machine Application

A production-ready slot machine web application with:
- **Python FastAPI backend** with real-time WebSocket
- **6-reel 3-3-4-4-5-5 variable grid** with xWays symbol
- **Autonomous RTP optimizer** running continuous Monte Carlo simulations  
- **HTML5 Canvas frontend** with neon glassmorphism UI
- **Developer Dashboard** for real-time RTP/variance visualization
- **Docker** single-command deployment

## Quick Start

```bash
cd webapp/
docker-compose up --build
```

Open http://localhost in your browser.

## Architecture

```
webapp/
├── backend/              FastAPI + WebSocket backend
│   ├── engine/           Slot math engine
│   │   ├── config.py     6-reel configuration
│   │   ├── reels.py      Variable-grid reel strips  
│   │   ├── evaluator.py  Ways-to-win evaluator
│   │   ├── bonus_engine.py  Three-tier bonus features
│   │   ├── monte_carlo.py   MC simulation
│   │   ├── optimizer.py     Background RTP optimizer
│   │   └── slot_machine.py  High-level facade
│   ├── ws_manager.py     WebSocket connection manager
│   ├── main.py           FastAPI app + routes
│   └── requirements.txt
├── frontend/             Static HTML5 Canvas frontend
│   ├── index.html
│   ├── css/style.css
│   └── js/
│       ├── app.js        Main orchestrator
│       ├── canvas_renderer.js  6-reel canvas engine
│       ├── ws_client.js  WebSocket client with reconnect
│       └── dev_dashboard.js  Real-time Charts.js dashboard
├── nginx/nginx.conf      Reverse proxy + static file server
├── Dockerfile            Multi-stage build
├── docker-compose.yml    Backend + frontend services
└── .dockerignore
```

## Game Features

- **6 reels, 3-3-4-4-5-5 layout** — 3,600 base ways to win
- **xWays symbol** — expands to fill entire reel, multiplying ways
- **Locked reels 5 & 6** — unlocked by 3+ scatter symbols
- **Tiered bonuses**: Free Spins (1/50), Cascade Multiplier (1/500), Grand Jackpot (1/5000)
- **12,600× max win cap** enforced throughout
- **96% target RTP** tuned by background optimizer

## Local Development (no Docker)

```bash
cd webapp/backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
# Open frontend/index.html in browser or use live-server
```

## WebSocket API

Connect to `ws://localhost/ws` (Docker) or `ws://localhost:8000/ws` (dev).

### Client → Server
```json
{"type": "spin", "bet": 1.0}
{"type": "set_bet", "bet": 5.0}
{"type": "reset_locks"}
{"type": "optimizer_start"}
{"type": "optimizer_stop"}
{"type": "ping"}
```

### Server → Client
```json
{"type": "config", ...game config...}
{"type": "reel_reveal", "reel_index": 2, "symbols": [3,5,2,4], "locked": false, "is_xways": true}
{"type": "spin_result", "total_win": 4.8, "win_lines": [...], "bonus": null}
{"type": "optimizer_update", "iteration": 42, "rtp": 0.9601, "history": [...]}
```

## REST API

| Endpoint | Method | Description |
|---|---|---|
| `/api/config` | GET | Game configuration |
| `/api/spin` | POST | Execute one spin |
| `/api/bet` | POST | Update bet |
| `/api/session` | GET | Session statistics |
| `/api/optimizer` | GET | Optimizer status |
| `/api/optimizer/start` | POST | Start optimizer |
| `/api/optimizer/stop` | POST | Stop optimizer |
| `/api/health` | GET | Health check |
| `/ws` | WS | Real-time WebSocket |
