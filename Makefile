.PHONY: build up down logs shell-backend shell-frontend clean dev

## Docker commands
build:
	docker-compose build

up:
	docker-compose up

up-bg:
	docker-compose up -d

down:
	docker-compose down

logs:
	docker-compose logs -f

logs-backend:
	docker-compose logs -f backend

logs-frontend:
	docker-compose logs -f frontend

shell-backend:
	docker-compose exec backend /bin/bash

clean:
	docker-compose down --volumes --rmi local

## Local development (no Docker)
dev:
	cd backend && PYTHONPATH=. uvicorn main:app --reload --port 8000

dev-install:
	pip install -r backend/requirements.txt
