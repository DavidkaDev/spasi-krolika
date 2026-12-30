package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"log"
	"net/http"
)

// Помощники: предметы на один раз за морковки. Каталог общий с игрой.
//
//go:embed helpers.json
var helpersJSON []byte

type Helper struct {
	ID    string `json:"id"`
	Price int    `json:"price"`
	// Seconds: сколько кролик неуязвим. Щит даёт это время после удара, чтобы уйти с дороги.
	Seconds float64 `json:"seconds"`
}

var helpers = func() map[string]Helper {
	var list []Helper
	if err := json.Unmarshal(helpersJSON, &list); err != nil {
		panic(err)
	}
	byID := make(map[string]Helper, len(list))
	for _, h := range list {
		byID[h.ID] = h
	}
	return byID
}()

var errNoHelper = errors.New("unknown helper")

// wingLanes: дорогу шире крылья не перелетят, большую нужно пройти самому.
const wingLanes = 3

// stock: сколько штук лежит про запас, spent: сколько морковок потрачено за всё время.
const helpersSchema = `
CREATE TABLE IF NOT EXISTS helpers (
	player_id BIGINT NOT NULL REFERENCES players(id),
	item      TEXT NOT NULL,
	stock     INTEGER NOT NULL,
	spent     INTEGER NOT NULL,
	PRIMARY KEY (player_id, item)
);
`

// BuyHelper покупает помощника про запас.
func (s *Store) BuyHelper(ctx context.Context, playerID int64, id string) error {
	return s.takeHelper(ctx, playerID, id, false)
}

// UseHelper тратит помощника из запаса, а если запаса нет, сразу покупает и тратит.
func (s *Store) UseHelper(ctx context.Context, playerID int64, id string) error {
	return s.takeHelper(ctx, playerID, id, true)
}

func (s *Store) takeHelper(ctx context.Context, playerID int64, id string, use bool) error {
	helper, ok := helpers[id]
	if !ok {
		return errNoHelper
	}
	tx, err := s.db.BeginTx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := tx.lockPlayer(ctx, playerID); err != nil {
		return err
	}
	var stock, balance int
	if err := tx.QueryRowContext(ctx,
		`SELECT (SELECT coalesce(sum(stock), 0) FROM helpers WHERE player_id = ?1 AND item = ?2), `+balanceSQL,
		playerID, id).Scan(&stock, &balance); err != nil {
		return err
	}
	add, spent := 1, helper.Price
	if use {
		add = 0
		if stock > 0 {
			add, spent = -1, 0
		}
	}
	if spent > balance {
		return errPoor
	}
	if _, err := tx.ExecContext(ctx, addHelperSQL, playerID, id, add, spent); err != nil {
		return err
	}
	return tx.Commit()
}

const addHelperSQL = `
	INSERT INTO helpers (player_id, item, stock, spent) VALUES (?1, ?2, ?3, ?4)
	ON CONFLICT (player_id, item) DO UPDATE
	SET stock = helpers.stock + excluded.stock, spent = helpers.spent + excluded.spent`

// ReturnHelper кладёт в запас помощника, который не успел сработать.
func (s *Store) ReturnHelper(ctx context.Context, playerID int64, id string) error {
	_, err := s.db.ExecContext(ctx, addHelperSQL, playerID, id, 1, 0)
	return err
}

func (s *Store) loadHelpers(ctx context.Context, playerID int64) (map[string]int, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT item, stock FROM helpers WHERE player_id = ?`, playerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stock := map[string]int{}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return nil, err
		}
		stock[id] = n
	}
	return stock, rows.Err()
}

// ---------- Покупка в магазине ----------

func (a *API) buyHelper(w http.ResponseWriter, r *http.Request, id int64) {
	var in struct {
		Item string `json:"item"`
	}
	if !read(w, r, &in) {
		return
	}
	switch err := a.store.BuyHelper(r.Context(), id, in.Item); {
	case errors.Is(err, errNoHelper):
		fail(w, http.StatusBadRequest, "Такого помощника нет")
	case errors.Is(err, errPoor):
		fail(w, http.StatusConflict, "Не хватает морковок")
	case err != nil:
		internal(w, err)
	default:
		a.me(w, r, id)
	}
}

// ---------- Помощь во время забега ----------

type helpedMsg struct {
	K      string  `json:"k"`
	Item   string  `json:"item"`
	Shield int     `json:"shield"`
	Ghost  float64 `json:"ghost"`
}

type noHelpMsg struct {
	K    string `json:"k"`
	Text string `json:"text"`
}

// help тратит помощника и включает его. База работает без блокировки мира, поэтому
// после списания проверяем кролика ещё раз и возвращаем предмет, если он уже не нужен.
func (a *API) help(c *client, id string) {
	ready, why := false, ""
	a.world.with(c.id, c, func(r *runner) { ready, why = a.world.canHelp(r, id) })
	if !ready {
		c.send(noHelpMsg{"nohelp", why})
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	if err := a.store.UseHelper(ctx, c.id, id); err != nil {
		text := "Не хватает морковок"
		if !errors.Is(err, errPoor) {
			log.Printf("use helper: %v", err)
			text = "Не получилось, попробуй ещё раз"
		}
		c.send(noHelpMsg{"nohelp", text})
		return
	}
	done := false
	a.world.with(c.id, c, func(r *runner) { done = a.world.help(r, id) })
	if done {
		return
	}
	back, stop := context.WithTimeout(context.Background(), writeTimeout)
	defer stop()
	if err := a.store.ReturnHelper(back, c.id, id); err != nil {
		log.Printf("return helper: %v", err)
	}
	c.send(noHelpMsg{"nohelp", ""})
}

// canHelp: каждый помощник работает один раз за уровень, иначе игру можно пройти за морковки.
func (w *World) canHelp(r *runner, id string) (bool, string) {
	if _, ok := helpers[id]; !ok || r.state != alive {
		return false, ""
	}
	if r.helped[id] == levelOf(r.score) {
		return false, "На этом уровне он уже помогал"
	}
	switch id {
	case "shield":
		return r.shield == 0, ""
	case "ghost":
		return r.ghostUntil <= w.now, ""
	case "wings":
		if _, _, lanes := w.road.pastRoad(r.col, r.row); lanes > wingLanes {
			return false, "Большую дорогу крылья не перелетят"
		}
	}
	return true, ""
}

func (w *World) help(r *runner, id string) bool {
	if ok, _ := w.canHelp(r, id); !ok {
		return false
	}
	if r.helped == nil {
		r.helped = map[string]int{}
	}
	r.helped[id] = levelOf(r.score)
	switch id {
	case "shield":
		r.shield = 1
	case "ghost":
		r.ghostUntil = w.now + helpers[id].Seconds
	}
	r.conn.send(helpedMsg{"helped", id, r.shield, r.ghostUntil})
	if id == "wings" {
		col, row, _ := w.road.pastRoad(r.col, r.row)
		// Прыжки до полёта больше не нужны, их номера заняты.
		r.ack = max(r.ack, r.received)
		w.place(r, col, row)
		w.land(r)
		r.slid = false // весь путь кролик пролетел
		w.sendSpawn(r)
	}
	return true
}

// pastRoad: клетка на траве сразу за ближайшей дорогой впереди и сколько полос до неё.
func (r *Road) pastRoad(col, row int) (toCol, toRow, lanes int) {
	for ; ; row++ {
		r.ensure(row + 1)
		if r.rows[row].Road {
			lanes++
		} else if lanes > 0 {
			if c, ok := r.freeCol(col, row); ok {
				return c, row, lanes
			}
		}
	}
}

// protected решает, переживёт ли кролик удар в момент t. Щит при этом теряет один удар.
func (r *runner) protected(t float64) bool {
	if t < r.ghostUntil {
		return true
	}
	if r.shield == 0 {
		return false
	}
	r.shield--
	r.tell = true
	r.ghostUntil = t + helpers["shield"].Seconds
	return true
}
