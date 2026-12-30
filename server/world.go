package main

import (
	"cmp"
	"crypto/rand"
	"encoding/hex"
	"math"
	"slices"
	"sync"
	"time"
)

const (
	tickEvery = 50 * time.Millisecond
	// Сервер считает прыжки с этой задержкой: за неё успевают дойти нажатия по сети,
	// и столкновение засчитывается там же, где его видел игрок.
	netDelay = 0.35
	simStep  = 1.0 / 60

	rowsAhead  = 26
	viewRows   = 22
	maxVisible = 30
	maxPlayers = 200
	maxQueue   = 40

	carrotRegrow = 20.0
	corpseTime   = 2.0
	// Сколько кролик ждёт игрока, у которого пропала связь.
	lostGrace = 10.0
	idleLimit = 180.0
	// Запас к отсчёту возрождения на сеть, и сколько может идти реклама.
	offerGrace = 3.0
	adLimit    = 90.0
)

// peer: соединение игрока. Методы не блокируются.
type peer interface {
	send(msg any)
	drop(reason string)
}

type runnerState int

const (
	out runnerState = iota // забег закончен, кролика в мире нет
	alive
	dead // сбит, решает, возрождаться ли
)

var steps = map[string][2]int{"up": {0, 1}, "down": {0, -1}, "left": {-1, 0}, "right": {1, 0}}

type hop struct {
	n   int
	dir string
	t   float64
}

type runner struct {
	id       int
	playerID int64
	name     string
	costume  string
	color    string
	role     string
	// best: рекорд игрока до этого забега.
	best  int
	conn  peer
	state runnerState

	col, row, score, carrots int
	lastCarrot               int
	dir                      string
	fromX, fromZ             float64
	hopping                  bool
	hopStart, freeAt, simT   float64
	queue                    []hop
	ack                      int

	startedAt, movedAt, deadAt, deadline, lostAt float64
	// received: номер последнего принятого прыжка, ack: последнего выполненного.
	received    int
	hitVelocity float64
	// hitAt: когда кролика сбили на экране игрока; 0: не сбивали. hitBy: скорость той машины.
	hitAt, hitBy float64
	revives      int
	// shield выдержит один удар, до ghostUntil машины кролика не задевают.
	shield int
	// helped: на каком уровне помощник сработал в последний раз.
	helped     map[string]int
	ghostUntil float64
	// slid: кролик только что сбежал по спуску, игра должна это показать.
	slid bool
	// Сколько сообщений в чат ещё можно написать подряд.
	chatAllowance, chatAt float64

	// changed: в этом тике другим нужно показать новое состояние.
	changed, tell bool
	// Ряды, о которых игрок уже знает.
	rowsFrom, rowsTo int

	// Зритель: забег закончен, игрок смотрит за другим кроликом.
	watching bool
	target   *runner
	targetID int
	seen     map[int]*runner
}

// World: одна дорога на всех. Каждый забег начинается с её начала, поэтому рекорды сравнимы.
type World struct {
	mu      sync.Mutex
	road    *Road
	runners map[int64]*runner
	nextID  int
	ticks   int
	now     float64
	eaten   map[int]*Row
	// shown: кролики, которых в этом тике видно другим.
	shown   []*runner
	started time.Time
	save    func(playerID int64, g Game) error
	saves   sync.WaitGroup
	closed  bool
	chatLog []chatLine
	// swears: сколько сообщений с матом написал игрок.
	swears map[int64]int
	chatID int
}

func newWorld(seed uint64, save func(int64, Game) error) *World {
	return &World{
		road: newRoad(seed), runners: map[int64]*runner{}, eaten: map[int]*Row{},
		started: time.Now(), save: save,
	}
}

func (w *World) clock() float64 { return time.Since(w.started).Seconds() }

// run двигает мир, пока не закроют stop.
func (w *World) run(stop <-chan struct{}) {
	ticker := time.NewTicker(tickEvery)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			w.tick(w.clock())
		}
	}
}

// close заканчивает и сохраняет все забеги перед остановкой сервера.
func (w *World) close() {
	w.mu.Lock()
	w.closed = true
	for _, r := range w.runners {
		w.finish(r, "restart")
		if r.conn != nil {
			r.conn.drop("restart")
		}
	}
	w.mu.Unlock()
	w.saves.Wait()
}

// ---------- Сообщения игроку ----------

type welcomeMsg struct {
	K   string  `json:"k"`
	Now float64 `json:"now"`
	// Slopes: между уровнями есть спуски.
	Slopes bool `json:"slopes"`
}

type spawnMsg struct {
	K       string  `json:"k"`
	Now     float64 `json:"now"`
	Ack     int     `json:"ack"`
	Col     int     `json:"col"`
	Row     int     `json:"row"`
	Score   int     `json:"score"`
	Carrots int     `json:"carrots"`
	Rows    []*Row  `json:"rows"`
	// Eaten: ряды, где морковки сейчас нет.
	Eaten  []int   `json:"eaten"`
	Shield int     `json:"shield"`
	Ghost  float64 `json:"ghost"`
	Slide  bool    `json:"slide,omitempty"`
}

type rabbitView struct {
	ID      int     `json:"id"`
	Name    string  `json:"name,omitempty"`
	Role    string  `json:"role,omitempty"`
	Costume string  `json:"costume,omitempty"`
	Color   string  `json:"color,omitempty"`
	Col     int     `json:"col"`
	Row     int     `json:"row"`
	Dir     string  `json:"dir"`
	Hit     float64 `json:"hit,omitempty"`
}

// viewMsg показывает зрителю дорогу вокруг выбранного кролика. Target 0: никто не бежит.
type viewMsg struct {
	K       string       `json:"k"`
	Now     float64      `json:"now"`
	Target  int          `json:"target"`
	Name    string       `json:"name"`
	Score   int          `json:"score"`
	Best    int          `json:"best"`
	Rabbits []rabbitView `json:"rabbits"`
	Rows    []*Row       `json:"rows"`
	Eaten   []int        `json:"eaten"`
}

type youView struct {
	Ack     int     `json:"ack"`
	Col     int     `json:"col"`
	Row     int     `json:"row"`
	Carrots int     `json:"carrots"`
	Shield  int     `json:"shield"`
	Ghost   float64 `json:"ghost"`
}

type tickMsg struct {
	K       string       `json:"k"`
	Now     float64      `json:"now"`
	Online  int          `json:"online"`
	You     *youView     `json:"you,omitempty"`
	Rabbits []rabbitView `json:"rabbits,omitempty"`
	Gone    []int        `json:"gone,omitempty"`
	Rows    []*Row       `json:"rows,omitempty"`
	Eaten   []int        `json:"eaten,omitempty"`
	Grown   []int        `json:"grown,omitempty"`
}

type deadMsg struct {
	K        string  `json:"k"`
	Velocity float64 `json:"velocity"`
	Offer    bool    `json:"offer"`
}

type overMsg struct {
	K       string `json:"k"`
	Score   int    `json:"score"`
	Carrots int    `json:"carrots"`
	Reason  string `json:"reason"`
}

type plainMsg struct {
	K string `json:"k"`
}

// ---------- Действия игрока ----------

// join вводит игрока в мир. Если его кролик ещё там (пропала связь), игра продолжается.
func (w *World) join(playerID int64, name, costume, color string, conn peer) bool {
	return w.enter(playerID, &Player{Name: name, Costume: costume, Color: color}, conn, false)
}

// enter вводит игрока в мир; watching: он пришёл только посмотреть на других.
func (w *World) enter(playerID int64, p *Player, conn peer, watching bool) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return false
	}
	r := w.runners[playerID]
	if r == nil {
		if len(w.runners) >= maxPlayers {
			return false
		}
		r = &runner{playerID: playerID}
		w.runners[playerID] = r
	} else if r.conn != nil {
		r.conn.drop("replaced")
	}
	r.conn, r.name, r.costume, r.color, r.lostAt = conn, p.Name, p.Costume, p.Color, 0
	r.role = p.Role
	r.best = max(r.best, p.Best)
	conn.send(welcomeMsg{"welcome", w.now, w.road.slopes})
	w.sendChat(conn)
	if r.state == alive && !watching {
		r.queue = nil
		w.sendSpawn(r)
		return true
	}
	w.finish(r, "")
	if watching {
		w.watch(r, 0)
		return true
	}
	w.spawn(r)
	return true
}

// leave: соединение закрылось. Живой кролик немного ждёт возвращения.
func (w *World) leave(playerID int64, conn peer) {
	w.mu.Lock()
	defer w.mu.Unlock()
	r := w.runners[playerID]
	if r == nil || r.conn != conn {
		return
	}
	r.conn = nil
	if r.state == alive {
		r.lostAt = w.now
		return
	}
	w.finish(r, "")
	delete(w.runners, playerID)
}

// with выполняет действие, если оно пришло по текущему соединению игрока.
func (w *World) with(playerID int64, conn peer, do func(*runner)) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if r := w.runners[playerID]; r != nil && r.conn == conn && !w.closed {
		do(r)
	}
}

func (w *World) hop(r *runner, h hop) {
	if r.state != alive || h.n <= r.received || len(r.queue) >= maxQueue {
		return
	}
	if _, ok := steps[h.dir]; !ok || math.IsNaN(h.t) {
		return
	}
	// Прошлое уже посчитано, а будущее ещё не наступило.
	h.t = max(r.simT, min(h.t, w.now+2*tickEvery.Seconds()))
	r.queue = append(r.queue, h)
	r.received = h.n
	r.movedAt = w.now
}

// ban убирает игрока из мира прямо сейчас.
func (w *World) ban(playerID int64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if r := w.runners[playerID]; r != nil {
		w.finish(r, "")
		if r.conn != nil {
			r.conn.drop("banned")
		}
	}
	w.unchat(playerID)
}

// hit: игра увидела столкновение. Ей можно верить: выдумывать его игроку невыгодно.
func (w *World) hit(r *runner, velocity, t float64) {
	if r.state != alive || r.hitAt > 0 || math.IsNaN(t) || math.IsNaN(velocity) || velocity == 0 {
		return
	}
	r.hitBy = max(-20, min(20, velocity))
	r.hitAt = max(r.simT, min(t, w.now+2*tickEvery.Seconds()))
}

func (w *World) again(r *runner) {
	if r.state == out {
		w.spawn(r)
	}
}

func (w *World) watchAd(r *runner) {
	if r.state == dead {
		r.deadline = w.now + adLimit
	}
}

// canRevive: на первом уровне возрождений мало, дошедшим дальше их не считают.
func (r *runner) canRevive() bool {
	return r.revives < cfg.MaxRevives || levelOf(r.score) > 1
}

func (w *World) revive(r *runner) {
	if r.state != dead || !r.canRevive() {
		return
	}
	r.revives++
	r.shield, r.ghostUntil = 0, 0
	col, row := w.road.safeSpot(r.col, r.row)
	w.place(r, col, row)
	w.sendSpawn(r)
}

// ---------- Забег ----------

func (w *World) spawn(r *runner) {
	w.nextID++
	r.id = w.nextID
	r.score, r.carrots, r.revives, r.ack = 0, 0, 0, 0
	r.lastCarrot = 0
	r.shield, r.ghostUntil, r.slid = 0, 0, false
	r.helped = nil
	r.startedAt = w.now
	r.watching, r.target = false, nil
	// Новички появляются рядом, а не друг в друге.
	w.place(r, r.id%5-2, 0)
	w.sendSpawn(r)
}

func (w *World) place(r *runner, col, row int) {
	r.state = alive
	r.col, r.row, r.dir = col, row, "up"
	r.hopping, r.queue = false, nil
	r.simT, r.freeAt, r.movedAt = w.now, w.now, w.now
	r.hitVelocity, r.hitAt = 0, 0
	r.changed = true
}

func (w *World) sendSpawn(r *runner) {
	rows, eaten := w.window(r)
	r.received = r.ack
	r.conn.send(spawnMsg{
		K: "spawn", Now: w.now, Ack: r.ack, Col: r.col, Row: r.row,
		Score: r.score, Carrots: r.carrots, Rows: rows, Eaten: eaten,
		Shield: r.shield, Ghost: r.ghostUntil, Slide: r.slid,
	})
	r.slid = false
}

// focus: ряд, вокруг которого игрок видит мир, и самый дальний пройденный ряд.
func (r *runner) focus() (row, far int) {
	if !r.watching {
		return r.row, max(r.row, r.score)
	}
	if r.target == nil {
		return 0, 0
	}
	return r.target.row, max(r.target.row, r.target.score)
}

// window собирает ряды вокруг игрока для новой сцены.
func (w *World) window(r *runner) (rows []*Row, eaten []int) {
	row, far := r.focus()
	r.rowsFrom = max(row, 0) - cfg.RowsBehind
	r.rowsTo = far + rowsAhead
	w.road.ensure(r.rowsTo)
	eaten = []int{}
	for i := r.rowsFrom; i <= r.rowsTo; i++ {
		if row := w.road.rows[i]; row != nil {
			rows = append(rows, row)
			if w.hidden(r, row) {
				eaten = append(eaten, i)
			}
		}
	}
	r.seen = map[int]*runner{}
	return rows, eaten
}

// watch выбирает, за кем смотреть: step 0 берёт лидера, 1 и -1 следующего и предыдущего.
func (w *World) watch(r *runner, step int) {
	if r.state != out || r.conn == nil {
		return
	}
	list := []*runner{}
	for _, o := range w.runners {
		if o != r && o.state == alive {
			list = append(list, o)
		}
	}
	slices.SortFunc(list, func(a, b *runner) int { return cmp.Or(b.score-a.score, a.id-b.id) })

	next := 0
	if at := slices.Index(list, r.target); r.watching && at >= 0 && len(list) > 0 {
		next = ((at+max(-1, min(1, step)))%len(list) + len(list)) % len(list)
	}
	r.watching, r.target, r.targetID, r.lastCarrot = true, nil, 0, 0
	msg := viewMsg{K: "view", Now: w.now, Rabbits: []rabbitView{}}
	if len(list) > 0 {
		t := list[next]
		r.target, r.targetID = t, t.id
		msg.Target, msg.Name, msg.Score, msg.Best = t.id, t.name, t.score, max(t.best, t.score)
		msg.Rabbits = append(msg.Rabbits, t.introduce())
	}
	msg.Rows, msg.Eaten = w.window(r)
	if r.target != nil {
		r.seen[r.targetID] = r.target
	}
	r.conn.send(msg)
}

// keepWatching находит нового кролика, когда за прежним смотреть больше нельзя.
func (w *World) keepWatching(r *runner) {
	if r.target != nil && r.target.id == r.targetID && w.visible(r.target) {
		return
	}
	for _, o := range w.shown {
		if o != r && o.state == alive {
			w.watch(r, 0)
			return
		}
	}
	if r.target != nil {
		w.watch(r, 0)
	}
}

// hidden: морковки в ряду для этого игрока сейчас нет. За забег её можно съесть один раз,
// иначе морковки можно было бы бесконечно собирать у старта.
func (w *World) hidden(r *runner, row *Row) bool {
	return row.Carrot != nil && (row.carrotBack > 0 || row.Index <= r.lastCarrot)
}

// finish закрывает забег и сохраняет его. Повторный вызов ничего не делает.
func (w *World) finish(r *runner, reason string) {
	if r.state == out {
		return
	}
	r.state = out
	r.best = max(r.best, r.score)
	r.queue = nil
	conn := r.conn
	if conn != nil {
		conn.send(overMsg{"over", r.score, r.carrots, reason})
	}
	raw := make([]byte, 16)
	_, _ = rand.Read(raw)
	game := Game{
		ID: hex.EncodeToString(raw), Score: r.score, Carrots: r.carrots,
		DurationMs: int((r.simT - r.startedAt) * 1000), PlayedAt: time.Now().UnixMilli(),
	}
	playerID := r.playerID
	w.saves.Add(1)
	go func() {
		defer w.saves.Done()
		if err := w.save(playerID, game); err != nil {
			logSaveError(err)
			return
		}
		if conn != nil {
			conn.send(plainMsg{"saved"})
		}
	}()
}

// at: где кролик в момент t.
func (r *runner) at(t float64) (float64, float64) {
	x, z := float64(r.col)*cfg.Tile, -float64(r.row)*cfg.Tile
	if !r.hopping {
		return x, z
	}
	k := min(1, max(0, (t-r.hopStart)/cfg.HopTime))
	return lerp(r.fromX, x, k), lerp(r.fromZ, z, k)
}

// advance досчитывает кролика до момента until.
func (w *World) advance(r *runner, until float64) {
	for r.state == alive && r.simT < until {
		t := min(r.simT+simStep, until)
		if r.hopping && t >= r.hopStart+cfg.HopTime {
			r.freeAt = r.hopStart + cfg.HopTime
			r.hopping = false
			w.land(r)
			if r.slid && r.conn != nil {
				w.sendSpawn(r)
			}
		}
		if !r.hopping && len(r.queue) > 0 && r.queue[0].t <= t {
			w.begin(r, r.queue[0])
			r.queue = r.queue[1:]
		}
		r.simT = t
		x, z := r.at(t)
		if v, ok := w.road.hit(x, z, t); ok && !r.protected(t) {
			w.crash(r, v)
		} else if r.hitAt > 0 && t >= r.hitAt {
			r.hitAt = 0
			if !r.protected(t) {
				w.crash(r, r.hitBy)
			}
		}
	}
}

func (w *World) begin(r *runner, h hop) {
	r.fromX, r.fromZ = float64(r.col)*cfg.Tile, -float64(r.row)*cfg.Tile
	step := steps[h.dir]
	col, row := r.col+step[0], r.row+step[1]
	w.road.ensure(row + 1)
	if row >= 0 && !w.road.isBlocked(col, row) {
		r.col, r.row = col, row
	}
	r.dir, r.ack = h.dir, h.n
	r.hopping, r.hopStart = true, max(h.t, r.freeAt)
	r.changed, r.tell = true, true
}

func (w *World) land(r *runner) {
	// С вершины спуска кролик сам сбегает на новый уровень.
	if end, ok := w.road.slopeEnd(r.row); ok && r.dir == "up" {
		w.road.ensure(end + 1)
		r.ack = max(r.ack, r.received)
		w.place(r, r.col, end)
		r.slid = true
	}
	r.score = max(r.score, r.row)
	row := w.road.rows[r.row]
	if row.Carrot != nil && *row.Carrot == r.col && !w.hidden(r, row) {
		r.carrots++
		r.lastCarrot = row.Index
		row.carrotBack = w.now + carrotRegrow
		w.eaten[row.Index] = row
		r.tell = true
	}
}

func (w *World) crash(r *runner, velocity float64) {
	r.state = dead
	r.hitVelocity = velocity
	r.deadAt = w.now
	r.deadline = w.now + cfg.ReviveSeconds + offerGrace
	r.queue = nil
	r.changed = true
	offer := r.canRevive() && r.conn != nil
	if r.conn != nil {
		r.conn.send(deadMsg{"dead", velocity, offer})
	}
	if !offer {
		w.finish(r, "")
	}
}

// visible: кролика видно другим, в том числе недолго после столкновения.
func (w *World) visible(r *runner) bool {
	return r.state == alive || (r.hitVelocity != 0 && w.now-r.deadAt < corpseTime)
}

func (w *World) tick(now float64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	w.now = now
	w.ticks++

	before := map[int]bool{}
	for i := range w.eaten {
		before[i] = true
	}
	online := 0
	for id, r := range w.runners {
		if r.conn != nil {
			online++
		}
		switch r.state {
		case alive:
			w.advance(r, now-netDelay)
			if r.state != alive {
				break
			}
			if r.conn == nil && now-r.lostAt > lostGrace {
				w.finish(r, "")
			} else if now-r.movedAt > idleLimit {
				w.finish(r, "idle")
			}
		case dead:
			if now > r.deadline {
				w.finish(r, "")
			}
		}
		if r.state == out && r.conn == nil && !w.visible(r) {
			delete(w.runners, id)
		}
	}

	var eaten, grown []int
	for i, row := range w.eaten {
		if !before[i] {
			eaten = append(eaten, i)
		}
		if now >= row.carrotBack {
			row.carrotBack = 0
			delete(w.eaten, i)
			grown = append(grown, i)
		}
	}

	w.shown = w.shown[:0]
	for _, r := range w.runners {
		if w.visible(r) {
			w.shown = append(w.shown, r)
		}
	}
	for _, r := range w.runners {
		if r.conn != nil {
			w.update(r, online, eaten, grown)
		}
	}
	for _, r := range w.runners {
		r.changed, r.tell = false, false
	}
}

// update отправляет игроку то, что изменилось рядом с ним.
func (w *World) update(r *runner, online int, eaten, grown []int) {
	msg := tickMsg{K: "tick", Now: w.now, Online: online}
	if r.watching {
		w.keepWatching(r)
	}
	if r.state != out || r.watching {
		if r.tell {
			msg.You = &youView{r.ack, r.col, r.row, r.carrots, r.shield, r.ghostUntil}
		}
		row, far := r.focus()
		add := func(from, to int) {
			for i := from; i <= to; i++ {
				msg.Rows = append(msg.Rows, w.road.rows[i])
				if w.hidden(r, w.road.rows[i]) {
					msg.Eaten = append(msg.Eaten, i)
				}
			}
		}
		if last := far + rowsAhead; last > r.rowsTo {
			w.road.ensure(last)
			add(r.rowsTo+1, last)
			r.rowsTo = last
		}
		// После возрождения игрок знает не всю дорогу: если он пошёл назад, досылаем её.
		if first := row - cfg.RowsBehind; first < r.rowsFrom {
			add(first, r.rowsFrom-1)
			r.rowsFrom = first
		}
		msg.Eaten = append(msg.Eaten, eaten...)
		for _, i := range grown {
			if i > r.lastCarrot {
				msg.Grown = append(msg.Grown, i)
			}
		}
		w.neighbours(r, &msg)
	}
	if w.ticks%20 == 0 || msg.You != nil || msg.Rabbits != nil || msg.Gone != nil ||
		msg.Rows != nil || msg.Eaten != nil || msg.Grown != nil {
		r.conn.send(msg)
	}
}

func (w *World) neighbours(r *runner, msg *tickMsg) {
	row, _ := r.focus()
	near := func(o *runner) bool {
		return w.visible(o) && o.row-row <= viewRows && row-o.row <= viewRows
	}
	for id, o := range r.seen {
		// Новый забег того же игрока получает новый id, старый кролик исчезает.
		if o.id != id || !near(o) {
			delete(r.seen, id)
			msg.Gone = append(msg.Gone, id)
		} else if o.changed {
			msg.Rabbits = append(msg.Rabbits, o.view())
		}
	}
	// В толпе свободных мест нет, и перебирать всех игроков не нужно.
	for _, o := range w.shown {
		if len(r.seen) >= maxVisible {
			return
		}
		if o == r || r.seen[o.id] != nil || !near(o) {
			continue
		}
		r.seen[o.id] = o
		msg.Rabbits = append(msg.Rabbits, o.introduce())
	}
}

// introduce: первая встреча, вместе с именем и видом.
func (r *runner) introduce() rabbitView {
	v := r.view()
	v.Name, v.Role, v.Costume, v.Color = r.name, r.role, r.costume, r.color
	return v
}

func (r *runner) view() rabbitView {
	return rabbitView{ID: r.id, Col: r.col, Row: r.row, Dir: r.dir, Hit: r.hitVelocity}
}
