package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
)

const boardSize = 30

type BoardRow struct {
	Place int    `json:"place"`
	Name  string `json:"name"`
	Best  int    `json:"best"`
	You   bool   `json:"you"`
}

type BoardYou struct {
	Place int `json:"place"`
	Best  int `json:"best"`
	// ToNext: сколько рядов до результата игрока выше; 0 у лидера.
	ToNext    int `json:"toNext"`
	NextPlace int `json:"nextPlace"`
}

type Board struct {
	Top []BoardRow `json:"top"`
	You *BoardYou  `json:"you"`
}

// Board возвращает лучших игроков и место самого игрока (playerID 0: гость).
// При равном рекорде место общее: 1, 2, 2, 4.
func (s *Store) Board(ctx context.Context, playerID int64) (*Board, error) {
	b := &Board{Top: []BoardRow{}}
	rows, err := s.db.QueryContext(ctx, `
		SELECT rank() OVER (ORDER BY best DESC), name, best, id = ? FROM players
		WHERE best > 0 AND id NOT IN (SELECT player_id FROM bans) ORDER BY best DESC, id LIMIT ?`, playerID, boardSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var r BoardRow
		if err := rows.Scan(&r.Place, &r.Name, &r.Best, &r.You); err != nil {
			return nil, err
		}
		b.Top = append(b.Top, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	var you BoardYou
	var next sql.NullInt64
	err = s.db.QueryRowContext(ctx, `
		SELECT best, (SELECT count(*) + 1 FROM players WHERE best > me.best),
			(SELECT min(best) FROM players WHERE best > me.best)
		FROM players me WHERE id = ? AND best > 0`, playerID).Scan(&you.Best, &you.Place, &next)
	if errors.Is(err, sql.ErrNoRows) {
		return b, nil
	}
	if err != nil {
		return nil, err
	}
	if next.Valid {
		you.ToNext = int(next.Int64) - you.Best
		if err := s.db.QueryRowContext(ctx,
			`SELECT count(*) + 1 FROM players WHERE best > ?`, next.Int64).Scan(&you.NextPlace); err != nil {
			return nil, err
		}
	}
	b.You = &you
	return b, nil
}

// board открыт всем; вошедшему игроку дополнительно показывает его место.
func (a *API) board(w http.ResponseWriter, r *http.Request) {
	var id int64
	if token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
		var err error
		if id, err = a.store.PlayerByToken(r.Context(), token); err != nil && !errors.Is(err, errNoPlayer) {
			internal(w, err)
			return
		}
	}
	b, err := a.store.Board(r.Context(), id)
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, http.StatusOK, b)
}
