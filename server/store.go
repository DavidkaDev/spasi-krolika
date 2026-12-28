package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

var errNoPlayer = errors.New("player not found")

const schema = `
CREATE TABLE IF NOT EXISTS players (
	id         INTEGER PRIMARY KEY,
	name       TEXT NOT NULL,
	name_key   TEXT NOT NULL UNIQUE,
	best       INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
	token      TEXT PRIMARY KEY,
	player_id  INTEGER NOT NULL REFERENCES players(id),
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS games (
	id          TEXT PRIMARY KEY,
	player_id   INTEGER NOT NULL REFERENCES players(id),
	score       INTEGER NOT NULL,
	carrots     INTEGER NOT NULL,
	duration_ms INTEGER NOT NULL,
	played_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS games_by_player ON games(player_id, played_at DESC);
`

type Game struct {
	ID         string `json:"id"`
	Score      int    `json:"score"`
	Carrots    int    `json:"carrots"`
	DurationMs int    `json:"durationMs"`
	PlayedAt   int64  `json:"playedAt"`
}

type Player struct {
	Name    string `json:"name"`
	Best    int    `json:"best"`
	Games   int    `json:"games"`
	Carrots int    `json:"carrots"`
	Recent  []Game `json:"recent"`
}

type Store struct{ db *sql.DB }

func openStore(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	// SQLite пишет в один поток; одно соединение избавляет от ошибок "database is locked".
	db.SetMaxOpenConns(1)
	for _, q := range []string{"PRAGMA journal_mode=WAL", "PRAGMA foreign_keys=ON", schema} {
		if _, err := db.Exec(q); err != nil {
			db.Close()
			return nil, err
		}
	}
	return &Store{db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

// Login находит игрока по имени (без учёта регистра) или создаёт нового.
// guestBest переносит рекорд, поставленный до ввода имени.
func (s *Store) Login(ctx context.Context, name string, guestBest int) (string, int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", 0, err
	}
	defer tx.Rollback()

	now := time.Now().UnixMilli()
	var id int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO players (name, name_key, best, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (name_key) DO UPDATE SET best = max(best, excluded.best)
		RETURNING id`, name, strings.ToLower(name), guestBest, now).Scan(&id)
	if err != nil {
		return "", 0, err
	}

	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", 0, err
	}
	token := hex.EncodeToString(raw)
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, ?)`, token, id, now); err != nil {
		return "", 0, err
	}
	return token, id, tx.Commit()
}

func (s *Store) PlayerByToken(ctx context.Context, token string) (int64, error) {
	var id int64
	err := s.db.QueryRowContext(ctx, `SELECT player_id FROM sessions WHERE token = ?`, token).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, errNoPlayer
	}
	return id, err
}

// SaveGame записывает игру и обновляет рекорд. Повтор с тем же id ничего не меняет.
func (s *Store) SaveGame(ctx context.Context, playerID int64, g Game) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	res, err := tx.ExecContext(ctx, `
		INSERT INTO games (id, player_id, score, carrots, duration_ms, played_at)
		VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
		g.ID, playerID, g.Score, g.Carrots, g.DurationMs, g.PlayedAt)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE players SET best = max(best, ?) WHERE id = ?`, g.Score, playerID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Player(ctx context.Context, id int64) (*Player, error) {
	p := &Player{Recent: []Game{}}
	err := s.db.QueryRowContext(ctx, `
		SELECT p.name, p.best, count(g.id), coalesce(sum(g.carrots), 0)
		FROM players p LEFT JOIN games g ON g.player_id = p.id
		WHERE p.id = ? GROUP BY p.id`, id).Scan(&p.Name, &p.Best, &p.Games, &p.Carrots)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNoPlayer
	}
	if err != nil {
		return nil, err
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT id, score, carrots, duration_ms, played_at FROM games
		WHERE player_id = ? ORDER BY played_at DESC, rowid DESC LIMIT 5`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var g Game
		if err := rows.Scan(&g.ID, &g.Score, &g.Carrots, &g.DurationMs, &g.PlayedAt); err != nil {
			return nil, err
		}
		p.Recent = append(p.Recent, g)
	}
	return p, rows.Err()
}
