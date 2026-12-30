package main

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type fakePeer struct {
	mu      sync.Mutex
	msgs    []any
	dropped string
}

func (p *fakePeer) send(m any)         { p.mu.Lock(); p.msgs = append(p.msgs, m); p.mu.Unlock() }
func (p *fakePeer) drop(reason string) { p.dropped = reason }

func count[T any](p *fakePeer) (n int, last T) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, m := range p.msgs {
		if v, ok := m.(T); ok {
			n++
			last = v
		}
	}
	return
}

type saved struct {
	mu    sync.Mutex
	games map[int64][]Game
}

func testWorld(seed uint64) (*World, *saved) {
	s := &saved{games: map[int64][]Game{}}
	return newWorld(seed, func(id int64, g Game) error {
		s.mu.Lock()
		s.games[id] = append(s.games[id], g)
		s.mu.Unlock()
		return nil
	}), s
}

func (w *World) skip(seconds float64) {
	for end := w.now + seconds; w.now < end; {
		w.tick(w.now + 0.05)
	}
}

func (w *World) press(id int64, conn peer, dir string) {
	w.with(id, conn, func(r *runner) { w.hop(r, hop{r.ack + len(r.queue) + 1, dir, w.now}) })
}

func TestRoadIsPassable(t *testing.T) {
	road := newRoad(7)
	road.ensure(600)
	for i := 3; i <= 600; i++ {
		row := road.rows[i]
		if row.Road {
			if len(row.Vehicles) == 0 || row.Velocity == 0 || len(row.blocked) != 0 {
				t.Fatalf("bad road %+v", row)
			}
		}
		if row.Carrot != nil && row.blocked[*row.Carrot] {
			t.Fatalf("carrot inside a tree in row %d", i)
		}
	}
	// Обход в ширину: от старта до последнего ряда всегда есть путь между деревьями.
	type cell struct{ c, r int }
	seen, queue, far := map[cell]bool{{0, 0}: true}, []cell{{0, 0}}, 0
	for len(queue) > 0 {
		p := queue[0]
		queue = queue[1:]
		far = max(far, p.r)
		for _, s := range steps {
			n := cell{p.c + s[0], p.r + s[1]}
			if n.r >= 0 && !seen[n] && !road.isBlocked(n.c, n.r) {
				seen[n] = true
				queue = append(queue, n)
			}
		}
	}
	if far != 600 {
		t.Fatalf("road is blocked after row %d", far)
	}
}

func TestVehicleLoops(t *testing.T) {
	for _, v := range []float64{-13.7, 5} {
		for _, now := range []float64{0, 1, 1e6} {
			if x := vehicleX(39, v, now); math.Abs(x) > cfg.LaneHalf {
				t.Fatalf("vehicle left the lane: %v", x)
			}
		}
	}
}

func TestHopsFollowClientTime(t *testing.T) {
	w, _ := testWorld(1)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	w.skip(1)
	start := w.now
	// Два прыжка вперёд пришли пачкой: второй начинается сразу после первого.
	w.with(1, p, func(r *runner) {
		w.hop(r, hop{1, "up", start - 0.05})
		w.hop(r, hop{2, "up", start - 0.05})
		w.hop(r, hop{2, "up", start}) // повтор номера не считается
		w.hop(r, hop{3, "вверх", start})
	})
	w.skip(1)
	if r.row != 2 || r.ack != 2 || math.Abs(r.freeAt-(start-0.05+2*cfg.HopTime)) > 1e-9 {
		t.Fatalf("row %d ack %d free %v", r.row, r.ack, r.freeAt-start)
	}
	if _, m := count[tickMsg](p); m.Online != 1 {
		t.Fatalf("online %d", m.Online)
	}
	// Назад за старт нельзя.
	for range 4 {
		w.press(1, p, "down")
	}
	w.skip(1)
	if r.row != 0 || r.score != 2 {
		t.Fatalf("row %d score %d", r.row, r.score)
	}
}

// После возрождения позади рекорда можно вернуться до самого старта, и дорога там есть.
func TestWalkBack(t *testing.T) {
	w, _ := testWorld(4)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	w.road.ensure(60)
	for _, row := range w.road.rows {
		row.Vehicles, row.blocked = nil, map[int]bool{}
	}
	w.with(1, p, func(r *runner) {
		r.score = 40
		w.place(r, 0, 30)
		w.sendSpawn(r)
	})
	known := map[int]bool{}
	_, spawn := count[spawnMsg](p)
	for _, row := range spawn.Rows {
		known[row.Index] = true
	}
	if known[20] || !known[21] || !known[40+rowsAhead] {
		t.Fatalf("spawn rows %d..%d", r.rowsFrom, r.rowsTo)
	}
	for range 30 {
		w.press(1, p, "down")
		w.skip(0.5)
		for _, msg := range p.msgs {
			if m, ok := msg.(tickMsg); ok {
				for _, row := range m.Rows {
					known[row.Index] = true
				}
			}
		}
		if !known[r.row-cfg.RowsBehind] {
			t.Fatalf("no ground behind row %d", r.row)
		}
	}
	if r.row != 0 || r.score != 40 || r.rowsFrom != -cfg.RowsBehind {
		t.Fatalf("row %d score %d from %d", r.row, r.score, r.rowsFrom)
	}
}

// toRoad ставит кролика на первую дорогу и ждёт столкновения.
func (w *World) toRoad(r *runner) {
	row := 3
	for !w.road.rows[row].Road {
		row++
	}
	r.row, r.hopping = row, false
	w.skip(25)
}

func TestCrashReviveFinish(t *testing.T) {
	w, s := testWorld(3)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	r := w.runners[1]
	w.toRoad(r)
	if n, m := count[deadMsg](p); n != 1 || !m.Offer || m.Velocity == 0 {
		t.Fatalf("dead %d %+v", n, m)
	}
	// toRoad ждёт дольше отсчёта: забег закончился сам и сохранён один раз.
	w.saves.Wait()
	if n, _ := count[overMsg](p); n != 1 || len(s.games[1]) != 1 {
		t.Fatalf("over %d saved %d", n, len(s.games[1]))
	}

	w.with(1, p, w.again)
	if r.state != alive || r.row != 0 {
		t.Fatal("not respawned")
	}
	r.row = 3
	for !w.road.rows[r.row].Road {
		r.row++
	}
	for i := 0; r.state == alive && i < 1000; i++ {
		w.skip(0.05)
	}
	if r.state != dead {
		t.Fatal("expected a revive offer after the crash")
	}
	w.with(1, p, w.revive)
	if r.state != alive || w.road.rows[r.row].Road || w.road.isBlocked(r.col, r.row) {
		t.Fatalf("bad revive: state %v row %d", r.state, r.row)
	}
	// Второе возрождение за забег не предлагается.
	w.toRoad(r)
	if n, m := count[deadMsg](p); n != 3 || m.Offer {
		t.Fatalf("dead %d %+v", n, m)
	}
	w.with(1, p, w.revive)
	w.saves.Wait()
	if r.state != out || len(s.games[1]) != 2 {
		t.Fatalf("state %v saved %d", r.state, len(s.games[1]))
	}
}

func TestCarrots(t *testing.T) {
	w, _ := testWorld(5)
	a, b := &fakePeer{}, &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", a)
	w.join(2, "Боря", "king", "#ff0000", b)
	index := 2
	for w.road.rows[index].Carrot == nil {
		index++
	}
	row := w.road.rows[index]
	ra, rb := w.runners[1], w.runners[2]
	grab := func(r *runner) int {
		before := r.carrots
		r.col, r.row = *row.Carrot, index
		w.land(r)
		r.row, r.col = 0, 0
		return r.carrots - before
	}
	if grab(ra) != 1 || grab(ra) != 0 || grab(rb) != 0 {
		t.Fatal("one carrot must be taken once")
	}
	w.skip(carrotRegrow + 1)
	if _, m := count[tickMsg](a); len(m.Grown) != 0 {
		t.Fatal("eaten carrot shown again in the same run")
	}
	if grab(ra) != 0 || grab(rb) != 1 {
		t.Fatal("regrown carrot is only for others")
	}
}

func TestPlayersSeeEachOther(t *testing.T) {
	w, _ := testWorld(1)
	a, b := &fakePeer{}, &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", a)
	w.join(2, "Боря", "king", "#ff0000", b)
	w.skip(0.1)
	seen := func(p *fakePeer) (views []rabbitView, gone int) {
		for _, m := range p.msgs {
			if v, ok := m.(tickMsg); ok {
				views = append(views, v.Rabbits...)
				gone += len(v.Gone)
			}
		}
		return
	}
	if v, _ := seen(a); len(v) != 1 || v[0].Name != "Боря" || v[0].Costume != "king" || v[0].Color != "#ff0000" {
		t.Fatalf("a sees %+v", v)
	}
	w.press(2, b, "up")
	w.skip(0.5)
	if v, _ := seen(a); len(v) != 2 || v[1].Row != 1 || v[1].Dir != "up" || v[1].Name != "" {
		t.Fatalf("a sees %+v", v)
	}
	w.runners[2].row = viewRows + 5
	w.runners[2].state = out
	w.skip(0.1)
	if _, gone := seen(a); gone != 1 {
		t.Fatalf("gone %d", gone)
	}
}

func TestWatchOthers(t *testing.T) {
	w, _ := testWorld(1)
	a, b, c := &fakePeer{}, &fakePeer{}, &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", a)
	watch := func(step int) viewMsg {
		w.with(1, a, func(r *runner) { w.watch(r, step) })
		_, m := count[viewMsg](a)
		return m
	}
	if n, _ := count[viewMsg](a); n != 0 || watch(0).K != "" {
		t.Fatal("a running player cannot watch")
	}
	w.with(1, a, func(r *runner) { w.finish(r, "") })
	if m := watch(0); m.Target != 0 || len(m.Rows) == 0 {
		t.Fatalf("empty world: %+v", m)
	}

	// Появился первый бегущий: зритель видит его сам, без нажатий.
	w.join(2, "Боря", "king", "#00ff00", b)
	w.skip(0.1)
	if _, m := count[viewMsg](a); m.Name != "Боря" || len(m.Rabbits) != 1 || m.Rabbits[0].Color != "#00ff00" {
		t.Fatalf("not switched: %+v", m)
	}
	w.join(3, "Вова", "cap", "#0000ff", c)
	if m := watch(1); m.Name != "Вова" {
		t.Fatalf("next: %+v", m.Name)
	}
	if m := watch(1); m.Name != "Боря" {
		t.Fatalf("loop: %+v", m.Name)
	}

	// Дорога достраивается вслед за тем, на кого смотрят.
	far := w.runners[1].rowsTo
	w.runners[2].row, w.runners[2].score = 12, 12
	w.skip(0.05)
	if w.runners[1].rowsTo != far+12 {
		t.Fatalf("rows to %d", w.runners[1].rowsTo)
	}
	// Забег закончился: переходим к следующему, а потом возвращаемся в игру.
	w.with(2, b, func(r *runner) { w.finish(r, "") })
	w.skip(corpseTime + 0.2)
	if _, m := count[viewMsg](a); m.Name != "Вова" {
		t.Fatalf("not moved on: %+v", m.Name)
	}
	w.with(1, a, w.again)
	if r := w.runners[1]; r.state != alive || r.watching {
		t.Fatal("cannot play after watching")
	}
}

func TestReconnect(t *testing.T) {
	w, s := testWorld(1)
	p := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", p)
	w.press(1, p, "up")
	w.skip(1)
	w.leave(1, p)
	w.skip(lostGrace - 2)

	again := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", again)
	if _, m := count[spawnMsg](again); m.Row != 1 || m.Score != 1 || m.Ack != 1 {
		t.Fatalf("run lost: %+v", m)
	}
	// Старое соединение больше ничем не управляет.
	w.press(1, p, "up")
	w.leave(1, p)
	// Вторая вкладка вытесняет первую.
	third := &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", third)
	if again.dropped != "replaced" {
		t.Fatalf("dropped %q", again.dropped)
	}
	w.leave(1, third)
	w.skip(lostGrace + 1)
	w.saves.Wait()
	if len(w.runners) != 0 || len(s.games[1]) != 1 || s.games[1][0].Score != 1 {
		t.Fatalf("runners %d saved %+v", len(w.runners), s.games[1])
	}
}

func TestIdleAndShutdown(t *testing.T) {
	w, s := testWorld(1)
	a, b := &fakePeer{}, &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", a)
	w.skip(idleLimit + 1)
	if _, m := count[overMsg](a); m.Reason != "idle" {
		t.Fatalf("over %+v", m)
	}
	w.join(2, "Боря", "cap", "#ff0000", b)
	w.close()
	if len(s.games[2]) != 1 || b.dropped != "restart" || w.join(3, "Вова", "cap", "#ff0000", a) {
		t.Fatal("shutdown must save runs and refuse new players")
	}
}

// 200 ботов прыгают одновременно: тик должен быть намного короче 50 мс.
func TestManyPlayers(t *testing.T) {
	w, _ := testWorld(9)
	rnd := rand.New(rand.NewPCG(1, 2))
	peers := make([]*fakePeer, maxPlayers)
	for i := range peers {
		peers[i] = &fakePeer{}
		if !w.join(int64(i), "Бот", "cap", "#ff0000", peers[i]) {
			t.Fatal("not joined")
		}
	}
	if w.join(9999, "Лишний", "cap", "#ff0000", &fakePeer{}) {
		t.Fatal("world must be full")
	}
	dirs := []string{"up", "up", "up", "left", "right"}
	const ticks = 600
	var took []time.Duration
	for range ticks {
		for i, p := range peers {
			p.msgs = nil
			r := w.runners[int64(i)]
			switch {
			case r.state == dead:
				w.with(int64(i), p, func(r *runner) { w.finish(r, "") })
			case r.state == out:
				w.with(int64(i), p, w.again)
			case rnd.IntN(5) == 0:
				w.press(int64(i), p, dirs[rnd.IntN(len(dirs))])
			}
		}
		start := time.Now()
		w.tick(w.now + 0.05)
		took = append(took, time.Since(start))
	}
	// Медиана: посторонняя нагрузка на компьютер не должна ронять тест.
	slices.Sort(took)
	median := took[ticks/2]
	t.Logf("tick: median %v, 95%% %v", median, took[ticks*95/100])
	if median > 25*time.Millisecond {
		t.Fatalf("tick is too slow: %v", median)
	}
}

func TestOnlineSocket(t *testing.T) {
	store := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	world := newWorld(1, func(id int64, g Game) error { return store.SaveGame(context.Background(), id, g) })
	stop := make(chan struct{})
	defer close(stop)
	go world.run(stop)
	srv := httptest.NewServer(newHandler(store, world, t.TempDir()))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	dial := func(token string) *websocket.Conn {
		ws, _, err := websocket.Dial(ctx, strings.Replace(srv.URL, "http", "ws", 1)+"/api/online", nil)
		if err != nil {
			t.Fatal(err)
		}
		ws.SetReadLimit(1 << 20)
		if err := wsjson.Write(ctx, ws, map[string]any{"k": "hello", "token": token}); err != nil {
			t.Fatal(err)
		}
		return ws
	}
	wait := func(ws *websocket.Conn, k string) map[string]any {
		for {
			var m map[string]any
			if err := wsjson.Read(ctx, ws, &m); err != nil {
				t.Fatalf("waiting for %s: %v", k, err)
			}
			if m["k"] == k {
				return m
			}
		}
	}

	bad := dial("wrong")
	if _, _, err := bad.Read(ctx); websocket.CloseStatus(err) != 4001 {
		t.Fatalf("wrong token: %v", err)
	}

	token, id, err := store.Login(ctx, "Аня", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}
	ws := dial(token)
	spawn := wait(ws, "spawn")
	if len(spawn["rows"].([]any)) != cfg.RowsBehind+rowsAhead+1 {
		t.Fatalf("rows %d", len(spawn["rows"].([]any)))
	}
	_ = wsjson.Write(ctx, ws, map[string]any{"k": "hop", "n": 1, "dir": "up", "t": spawn["now"]})
	for {
		if you, ok := wait(ws, "tick")["you"].(map[string]any); ok && you["ack"] == 1.0 && you["row"] == 1.0 {
			break
		}
	}
	time.Sleep(300 * time.Millisecond)
	_ = wsjson.Write(ctx, ws, map[string]any{"k": "quit"})
	if m := wait(ws, "over"); m["score"] != 1.0 {
		t.Fatalf("over %+v", m)
	}
	wait(ws, "saved")
	if p, err := store.Player(ctx, id); err != nil || p.Best != 1 || p.Games != 1 {
		t.Fatalf("player %+v %v", p, err)
	}

	// Чужой сайт не может открыть соединение из браузера игрока.
	_, _, err = websocket.Dial(ctx, strings.Replace(srv.URL, "http", "ws", 1)+"/api/online",
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"https://evil.example"}}})
	if err == nil {
		t.Fatal("foreign origin accepted")
	}
}

// Тот же забег без WebSocket: длинный ответ и отдельные запросы, пришедшие не по порядку.
func TestOnlineStream(t *testing.T) {
	store := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	world := newWorld(1, func(id int64, g Game) error { return store.SaveGame(context.Background(), id, g) })
	stop := make(chan struct{})
	defer close(stop)
	go world.run(stop)
	srv := httptest.NewUnstartedServer(newHandler(store, world, t.TempDir()))
	// Длинный ответ должен пережить обычные пределы сервера.
	srv.Config.ReadTimeout = 500 * time.Millisecond
	srv.Config.WriteTimeout = 500 * time.Millisecond
	srv.Start()
	defer srv.Close()

	post := func(path string, body any) *http.Response {
		data, _ := json.Marshal(body)
		res, err := http.Post(srv.URL+path, "application/json", bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	wait := func(d *json.Decoder, k string) map[string]any {
		for {
			var m map[string]any
			if err := d.Decode(&m); err != nil {
				t.Fatalf("waiting for %s: %v", k, err)
			}
			if m["k"] == k {
				return m
			}
		}
	}

	bad := post("/api/live", map[string]any{"token": "wrong"})
	defer bad.Body.Close()
	if m := wait(json.NewDecoder(bad.Body), "close"); m["code"] != 4001.0 {
		t.Fatalf("wrong token: %v", m)
	}
	if res := post("/api/live/wrong", map[string]any{"n": 1}); res.StatusCode != 410 {
		t.Fatalf("unknown line: %d", res.StatusCode)
	}

	token, id, err := store.Login(context.Background(), "Аня", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}
	res := post("/api/live", map[string]any{"token": token})
	defer res.Body.Close()
	in := json.NewDecoder(res.Body)
	line := wait(in, "line")["id"].(string)
	spawn := wait(in, "spawn")
	say := func(n int, msg map[string]any) {
		r := post("/api/live/"+line, map[string]any{"n": n, "msg": msg})
		r.Body.Close()
		if r.StatusCode != 204 {
			t.Fatalf("message %d: status %d", n, r.StatusCode)
		}
	}
	now := spawn["now"].(float64)
	say(2, map[string]any{"k": "hop", "n": 2, "dir": "up", "t": now + 0.2})
	say(1, map[string]any{"k": "hop", "n": 1, "dir": "up", "t": now})
	for {
		if you, ok := wait(in, "tick")["you"].(map[string]any); ok && you["ack"] == 2.0 && you["row"] == 2.0 {
			break
		}
	}
	time.Sleep(1200 * time.Millisecond)
	say(3, map[string]any{"k": "quit"})
	if m := wait(in, "over"); m["score"] != 2.0 {
		t.Fatalf("over %+v", m)
	}
	wait(in, "saved")
	if p, err := store.Player(context.Background(), id); err != nil || p.Best != 2 || p.Games != 1 {
		t.Fatalf("player %+v %v", p, err)
	}

	// Новое соединение того же игрока закрывает прежнее.
	other := post("/api/live", map[string]any{"token": token})
	defer other.Body.Close()
	if m := wait(in, "close"); m["code"] != 4000.0 || m["reason"] != "replaced" {
		t.Fatalf("close %+v", m)
	}
}
