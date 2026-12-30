package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"regexp"
	"time"
)

// Каталог общий для сервера и игры: игра импортирует этот же файл.
//
//go:embed costumes.json
var costumesJSON []byte

type Costume struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Price int    `json:"price"`
}

const defaultCostume = "classic"

var costumes = func() map[string]Costume {
	var list []Costume
	if err := json.Unmarshal(costumesJSON, &list); err != nil {
		panic(err)
	}
	byID := make(map[string]Costume, len(list))
	for _, c := range list {
		byID[c.ID] = c
	}
	return byID
}()

var (
	errNoCostume = errors.New("unknown costume")
	errNotOwned  = errors.New("costume not owned")
	errColor     = errors.New("bad color")
	errPoor      = errors.New("not enough carrots")
)

const shopSchema = `
CREATE TABLE IF NOT EXISTS purchases (
	player_id INTEGER NOT NULL REFERENCES players(id),
	costume   TEXT NOT NULL,
	price     INTEGER NOT NULL,
	bought_at INTEGER NOT NULL,
	PRIMARY KEY (player_id, costume)
);
`

// Морковки за все игры минус потраченные.
const balanceSQL = `
	(SELECT coalesce(sum(carrots), 0) FROM games WHERE player_id = ?1) -
	(SELECT coalesce(sum(price), 0) FROM purchases WHERE player_id = ?1) -
	(SELECT coalesce(sum(spent), 0) FROM helpers WHERE player_id = ?1)`

// migrateShop добавляет магазин в базу, созданную до его появления.
func (s *Store) migrateShop() error {
	if _, err := s.db.Exec(shopSchema + helpersSchema + bansSchema); err != nil {
		return err
	}
	return errors.Join(
		s.addColumn("costume", "TEXT NOT NULL DEFAULT 'classic'"),
		s.addColumn("color", "TEXT NOT NULL DEFAULT '#fbf7f0'"))
}

// Buy списывает морковки и сразу надевает костюм. Уже купленный второй раз не оплачивается.
func (s *Store) Buy(ctx context.Context, playerID int64, id string) error {
	costume, ok := costumes[id]
	if !ok {
		return errNoCostume
	}
	tx, err := s.db.BeginTx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := tx.lockPlayer(ctx, playerID); err != nil {
		return err
	}

	var owned, balance int
	if err := tx.QueryRowContext(ctx,
		`SELECT (SELECT count(*) FROM purchases WHERE player_id = ?1 AND costume = ?2), `+balanceSQL,
		playerID, id).Scan(&owned, &balance); err != nil {
		return err
	}
	if owned == 0 && costume.Price > 0 {
		if balance < costume.Price {
			return errPoor
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO purchases (player_id, costume, price, bought_at) VALUES (?, ?, ?, ?)`,
			playerID, id, costume.Price, time.Now().UnixMilli()); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE players SET costume = ? WHERE id = ?`, id, playerID); err != nil {
		return err
	}
	return tx.Commit()
}

// Wear надевает костюм, который уже есть у игрока.
func (s *Store) Wear(ctx context.Context, playerID int64, id string) error {
	if _, ok := costumes[id]; !ok {
		return errNoCostume
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE players SET costume = ?2 WHERE id = ?1 AND (?2 = ?3
			OR EXISTS (SELECT 1 FROM purchases WHERE player_id = ?1 AND costume = ?2))`,
		playerID, id, defaultCostume)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n > 0 {
		return err
	}
	return errNotOwned
}

var colorRe = regexp.MustCompile(`^#[0-9a-f]{6}$`)

// Paint красит кролика в любой цвет. Это бесплатно.
func (s *Store) Paint(ctx context.Context, playerID int64, color string) error {
	if !colorRe.MatchString(color) {
		return errColor
	}
	_, err := s.db.ExecContext(ctx, `UPDATE players SET color = ? WHERE id = ?`, color, playerID)
	return err
}

// loadShop дополняет игрока балансом и костюмами.
func (s *Store) loadShop(ctx context.Context, playerID int64, p *Player) error {
	if err := s.db.QueryRowContext(ctx,
		`SELECT costume, color, `+balanceSQL+` FROM players WHERE id = ?1`, playerID).Scan(&p.Costume, &p.Color, &p.Balance); err != nil {
		return err
	}
	var err error
	if p.Helpers, err = s.loadHelpers(ctx, playerID); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT costume FROM purchases WHERE player_id = ? ORDER BY bought_at`, playerID)
	if err != nil {
		return err
	}
	defer rows.Close()
	p.Owned = []string{defaultCostume}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		p.Owned = append(p.Owned, id)
	}
	return rows.Err()
}
