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
CREATE INDEX IF NOT EXISTS players_by_best ON players(best DESC);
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
	// Balance: морковки, которые ещё можно потратить.
	Balance int      `json:"balance"`
	Owned   []string `json:"owned"`
	Costume string   `json:"costume"`
	// Helpers: сколько помощников лежит про запас.
	Helpers map[string]int `json:"helpers"`
	// Role: админ и заместители могут банить игроков.
	Role   string `json:"role,omitempty"`
	Color  string `json:"color"`
	HasPin bool   `json:"hasPin"`
}

type Store struct{ db DB }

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
	s := &Store{DB{db, false}}
	if err := errors.Join(s.migrateShop(), s.migratePin()); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

// Login проверяет PIN и открывает вход с нового устройства. Свободное имя создаёт игрока.
// guestBest переносит рекорд, поставленный до ввода имени.
func (s *Store) Login(ctx context.Context, name, pin string, guestBest int) (string, int64, error) {
	if !pinRe.MatchString(pin) {
		return "", 0, errPinShape
	}
	key := strings.ToLower(name)
	id, err := s.playerByName(ctx, key)
	if errors.Is(err, errNoPlayer) {
		if err := checkNewPin(pin); err != nil {
			return "", 0, err
		}
		salt, hash, err := newPinHash(pin)
		if err != nil {
			return "", 0, err
		}
		err = s.db.QueryRowContext(ctx, `
			INSERT INTO players (name, name_key, best, created_at, pin_salt, pin_hash)
			VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (name_key) DO NOTHING RETURNING id`,
			name, key, guestBest, time.Now().UnixMilli(), salt, hash).Scan(&id)
		if err == nil {
			return s.openSession(ctx, id)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return "", 0, err
		}
		// Имя только что занял кто-то другой: дальше как обычный вход.
		if id, err = s.playerByName(ctx, key); err != nil {
			return "", 0, err
		}
	} else if err != nil {
		return "", 0, err
	}

	if err := s.verifyPin(ctx, id, pin); err != nil {
		return "", 0, err
	}
	if banned, err := s.banned(ctx, id); err != nil {
		return "", 0, err
	} else if banned {
		return "", 0, errBanned
	}
	if _, err := s.db.ExecContext(ctx,
		`UPDATE players SET best = CASE WHEN best < ?1 THEN ?1 ELSE best END WHERE id = ?2`, guestBest, id); err != nil {
		return "", 0, err
	}
	return s.openSession(ctx, id)
}

func (s *Store) playerByName(ctx context.Context, key string) (int64, error) {
	var id int64
	err := s.db.QueryRowContext(ctx, `SELECT id FROM players WHERE name_key = ?`, key).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, errNoPlayer
	}
	return id, err
}

// HasPin сообщает, задан ли PIN у игрока с таким именем.
func (s *Store) HasPin(ctx context.Context, name string) (bool, error) {
	var has bool
	err := s.db.QueryRowContext(ctx,
		`SELECT pin_hash <> '' FROM players WHERE name_key = ?`, strings.ToLower(name)).Scan(&has)
	if errors.Is(err, sql.ErrNoRows) {
		return false, errNoPlayer
	}
	return has, err
}

// Names подсказывает имена по первым буквам, сначала лучших игроков.
func (s *Store) Names(ctx context.Context, prefix string) ([]string, error) {
	pattern := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(strings.ToLower(prefix)) + "%"
	rows, err := s.db.QueryContext(ctx,
		`SELECT name FROM players WHERE name_key LIKE ? ESCAPE '\' ORDER BY best DESC, id LIMIT 5`, pattern)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names := []string{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}
	return names, rows.Err()
}

func (s *Store) openSession(ctx context.Context, id int64) (string, int64, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", 0, err
	}
	token := hex.EncodeToString(raw)
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO sessions (token, player_id, created_at) VALUES (?, ?, ?)`, token, id, time.Now().UnixMilli())
	return token, id, err
}

func (s *Store) PlayerByToken(ctx context.Context, token string) (int64, error) {
	var id int64
	err := s.db.QueryRowContext(ctx, `
		SELECT player_id FROM sessions s WHERE token = ?
			AND NOT EXISTS (SELECT 1 FROM bans WHERE player_id = s.player_id)`, token).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, errNoPlayer
	}
	return id, err
}

// SaveGame записывает игру и обновляет рекорд. Повтор с тем же id ничего не меняет.
func (s *Store) SaveGame(ctx context.Context, playerID int64, g Game) error {
	tx, err := s.db.BeginTx(ctx)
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
		`UPDATE players SET best = CASE WHEN best < ?1 THEN ?1 ELSE best END WHERE id = ?2`, g.Score, playerID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Player(ctx context.Context, id int64) (*Player, error) {
	p := &Player{Recent: []Game{}}
	err := s.db.QueryRowContext(ctx, `
		SELECT p.name, p.best, p.pin_hash <> '', count(g.id), coalesce(sum(g.carrots), 0)
		FROM players p LEFT JOIN games g ON g.player_id = p.id
		WHERE p.id = ? GROUP BY p.id`, id).Scan(&p.Name, &p.Best, &p.HasPin, &p.Games, &p.Carrots)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNoPlayer
	}
	if err != nil {
		return nil, err
	}

	if p.Role, err = s.role(ctx, id, p.Name); err != nil {
		return nil, err
	}
	if err := s.loadShop(ctx, id, p); err != nil {
		return nil, err
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT id, score, carrots, duration_ms, played_at FROM games
		WHERE player_id = ? ORDER BY played_at DESC, id DESC LIMIT 5`, id)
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
