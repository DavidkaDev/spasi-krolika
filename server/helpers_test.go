package main

import (
	"math"
	"path/filepath"
	"testing"
)

func helper(id string) map[string]string { return map[string]string{"item": id} }

func TestBuyAndUseHelpers(t *testing.T) {
	store := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	ctx := t.Context()
	_, id, err := store.Login(ctx, "Аня", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.UseHelper(ctx, id, "shield"); err != errPoor {
		t.Fatalf("used without carrots: %v", err)
	}
	if err := store.SaveGame(ctx, id, Game{ID: "a", Carrots: 18}); err != nil {
		t.Fatal(err)
	}
	check := func(stock, balance int) {
		t.Helper()
		p, err := store.Player(ctx, id)
		if err != nil || p.Helpers["shield"] != stock || p.Balance != balance {
			t.Fatalf("%v %+v", err, p)
		}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(store.BuyHelper(ctx, id, "shield"))
	check(1, 10)
	must(store.UseHelper(ctx, id, "shield")) // из запаса, бесплатно
	check(0, 10)
	must(store.UseHelper(ctx, id, "shield")) // запаса нет: сразу за морковки
	check(0, 2)
	must(store.ReturnHelper(ctx, id, "shield"))
	check(1, 2)
	if store.BuyHelper(ctx, id, "shield") != errPoor || store.BuyHelper(ctx, id, "nope") != errNoHelper {
		t.Fatal("bad purchase accepted")
	}
	if store.Buy(ctx, id, "cap") != errPoor {
		t.Fatal("carrots spent twice")
	}
}

func TestHelperAPI(t *testing.T) {
	h := newServer(t, filepath.Join(t.TempDir(), "t.db"))
	in := call(t, h, "POST", "/api/login", "", login("Аня", testPin), 200)
	call(t, h, "POST", "/api/helper", in.Token, helper("shield"), 409)
	call(t, h, "POST", "/api/helper", in.Token, helper("nope"), 400)
	call(t, h, "POST", "/api/helper", "", helper("shield"), 401)
	call(t, h, "POST", "/api/games", in.Token, game(1, 20, 17, 20000), 200)
	out := call(t, h, "POST", "/api/helper", in.Token, helper("wings"), 200)
	if out.Player.Balance != 2 || out.Player.Helpers["wings"] != 1 {
		t.Fatalf("%+v", out.Player)
	}
}

func TestShieldSavesOnce(t *testing.T) {
	w, _ := testWorld(3)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	w.with(1, p, func(r *runner) {
		if !w.help(r, "shield") || w.help(r, "shield") {
			t.Fatal("exactly one shield at a time")
		}
	})
	r.row = 3
	for !w.road.rows[r.row].Road {
		r.row++
	}
	for i := 0; r.shield > 0 && i < 1000; i++ {
		w.skip(0.05)
	}
	if r.shield != 0 || r.state != alive || r.ghostUntil <= r.simT {
		t.Fatalf("shield %v state %v", r.shield, r.state)
	}
	if _, m := count[tickMsg](p); m.You == nil || m.You.Shield != 0 {
		t.Fatalf("player was not told: %+v", m.You)
	}
	w.skip(25)
	if r.state == alive {
		t.Fatal("shield never ends")
	}
	if w.help(r, "shield") {
		t.Fatal("helped a dead rabbit")
	}
}

func TestGhost(t *testing.T) {
	w, _ := testWorld(3)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	r.row = 3
	for !w.road.rows[r.row].Road {
		r.row++
	}
	w.help(r, "ghost")
	r.ghostUntil = w.now + 30
	w.skip(29)
	if r.state != alive {
		t.Fatal("hit while invisible")
	}
	w.skip(25)
	if r.state == alive {
		t.Fatal("invisible forever")
	}
}

func TestWings(t *testing.T) {
	flown, refused := 0, 0
	for seed := range uint64(40) {
		w, _ := testWorld(seed)
		p := &fakePeer{}
		w.join(1, "Аня", "cap", "#ff0000", p)
		r := w.runners[1]
		for i := range 12 {
			r.helped = nil
			from := r.row
			_, to, lanes := w.road.pastRoad(r.col, r.row)
			w.press(1, p, "left") // прыжок ещё в очереди, а кролик уже улетел
			ok := false
			w.with(1, p, func(r *runner) { ok = w.help(r, "wings") })
			if ok != (lanes <= wingLanes) {
				t.Fatalf("seed %d: %d lanes, helped %v", seed, lanes, ok)
			}
			if !ok {
				refused++
				if r.row != from {
					t.Fatal("moved without wings")
				}
				break
			}
			flown++
			if r.row != to || w.road.isBlocked(r.col, r.row) || w.road.rows[r.row].Road || r.score != r.row {
				t.Fatalf("seed %d: %d -> %d", seed, from, r.row)
			}
			if _, m := count[spawnMsg](p); m.Row != r.row || m.Ack != i+1 {
				t.Fatalf("spawn %+v, row %d", m.Ack, r.row)
			}
			w.skip(0.5)
			if r.row != to || r.state != alive {
				t.Fatal("old hops were not dropped")
			}
		}
	}
	if flown == 0 || refused == 0 {
		t.Fatalf("flown %d refused %d", flown, refused)
	}
}

// Один и тот же помощник работает раз за уровень, на новом уровне снова.
func TestHelperOncePerLevel(t *testing.T) {
	w, _ := testWorld(3)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	w.help(r, "ghost")
	w.skip(10)
	if ok, why := w.canHelp(r, "ghost"); ok || why == "" {
		t.Fatal("twice on one level")
	}
	r.score = cfg.LevelRows
	if ok, _ := w.canHelp(r, "ghost"); !ok {
		t.Fatal("refused on a new level")
	}
}

// На больших дорогах машины медленнее, но просветы между ними не сжимаются.
func TestWideRoadsAreSlower(t *testing.T) {
	wide, narrow := []float64{}, []float64{}
	for seed := range uint64(40) {
		road := newRoad(seed)
		road.ensure(cfg.LevelRows * 6)
		for i := 3; i < cfg.LevelRows*6; i++ {
			if !road.rows[i].Road {
				continue
			}
			from, to := i, i
			for road.rows[to].Road {
				to++
			}
			d := difficulty(from)
			top := cfg.SpeedMax + d*cfg.SpeedBonus
			for ; i < to; i++ {
				speed := math.Abs(road.rows[i].Velocity)
				if to-from >= cfg.WideLanes {
					if speed > (cfg.SpeedMax+difficulty(i)*cfg.SpeedBonus)*cfg.WideSpeed+0.01 {
						t.Fatalf("seed %d row %d: %v", seed, i, speed)
					}
					wide = append(wide, speed/top)
				} else {
					narrow = append(narrow, speed/top)
				}
			}
		}
	}
	mean := func(v []float64) (s float64) {
		for _, x := range v {
			s += x
		}
		return s / float64(len(v))
	}
	if k := mean(wide) / mean(narrow); k > 0.78 || k < 0.62 {
		t.Fatalf("wide roads are %.2f of normal speed", k)
	}
}

// Зимой с вершины спуска кролик сам сбегает на новый уровень, а обратно не заберётся.
func TestSlopes(t *testing.T) {
	for seed := range uint64(20) {
		w, _ := testWorld(seed)
		w.road.slopes = true
		p := &fakePeer{}
		w.join(1, "Аня", "cap", "#ff0000", p)
		r := w.runners[1]
		for level := 1; level <= 3; level++ {
			start, top := w.road.highway(level)
			end := level * cfg.LevelRows
			w.road.ensure(end + 1)
			for i := start; i < end; i++ {
				row := w.road.rows[i]
				if row.Road != (i < top) || row.Slope != (i > top) || (row.Slope && row.Carrot != nil) {
					t.Fatalf("seed %d: bad row %+v", seed, row)
				}
			}
			for i := start; i < top; i++ {
				w.road.rows[i].Vehicles = nil
			}
			w.with(1, p, func(r *runner) { w.place(r, 2, top-1); w.sendSpawn(r) })
			w.press(1, p, "up")
			w.press(1, p, "up") // лишний прыжок не должен сработать на новом уровне
			w.skip(1)
			if _, m := count[spawnMsg](p); r.row != end || r.col != 2 || r.score != end || !m.Slide || m.Row != end || m.Ack != r.ack {
				t.Fatalf("seed %d level %d: row %d, spawn slide %v row %d", seed, level, r.row, m.Slide, m.Row)
			}
			w.press(1, p, "down")
			w.skip(1)
			if r.row != end {
				t.Fatal("climbed the slope")
			}
		}
	}
}

// Игра сообщает об ударе, который видел игрок: он засчитывается, даже если сервер его не заметил.
func TestReportedHit(t *testing.T) {
	w, _ := testWorld(3)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	w.skip(1)
	w.help(r, "shield")
	w.with(1, p, func(r *runner) { w.hit(r, 6, w.now) })
	w.skip(1)
	if r.state != alive || r.shield != 0 {
		t.Fatal("shield must take the reported hit")
	}
	w.skip(3)
	w.with(1, p, func(r *runner) { w.hit(r, 6, w.now) })
	w.skip(1)
	if n, m := count[deadMsg](p); r.state != dead || n != 1 || m.Velocity != 6 {
		t.Fatalf("state %v, dead %d %+v", r.state, n, m)
	}
	w.with(1, p, w.revive)
	w.skip(2)
	if r.state != alive {
		t.Fatal("the old hit came back")
	}
}

// Прыжок с опозданием сети до 0,3 с засчитывается вовремя: кролика не сбивает машина, от которой он уже ушёл.
func TestLateHopIsNotHit(t *testing.T) {
	w, _ := testWorld(3)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	w.skip(1)
	pressed := w.now
	w.skip(0.3)
	w.with(1, p, func(r *runner) { w.hop(r, hop{1, "up", pressed}) })
	if got := r.queue[0].t; got != pressed {
		t.Fatalf("hop moved from %v to %v", pressed, got)
	}
}
