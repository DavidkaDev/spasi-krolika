package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

const (
	helloTimeout = 5 * time.Second
	writeTimeout = 5 * time.Second
	pingEvery    = 10 * time.Second
	// Прыжков бывает не больше 7 в секунду; запас на пачку после обрыва связи.
	messageRate  = 30.0
	messageBurst = 90.0
)

func logSaveError(err error) { log.Printf("save online game: %v", err) }

// Причины закрытия, которые понимает игра.
const (
	closeDropped = 4000
	closeDenied  = 4001
	closeFull    = 4002
)

// wire: способ доставки. Обычно это WebSocket, а где его не пропускает
// веб-сервер, подходит длинный ответ на обычный запрос (stream.go).
type wire interface {
	write(ctx context.Context, data []byte) error
	close(code int, reason string)
}

// client: одно соединение. Отправка идёт через очередь, чтобы медленная сеть
// одного игрока не тормозила общий мир.
type client struct {
	wire   wire
	id     int64
	queue  chan []byte
	cancel context.CancelFunc
	once   sync.Once

	allowance float64
	last      time.Time
}

func newClient(w wire, cancel context.CancelFunc) *client {
	return &client{wire: w, queue: make(chan []byte, 128), cancel: cancel, allowance: messageBurst, last: time.Now()}
}

func (c *client) send(msg any) {
	data, err := json.Marshal(msg)
	if err != nil {
		log.Printf("encode message: %v", err)
		return
	}
	select {
	case c.queue <- data:
	default:
		c.cancel() // очередь полна: связь безнадёжно отстала
	}
}

// drop закрывает соединение; ожидание ответа идёт в стороне от мира.
func (c *client) drop(reason string) {
	c.once.Do(func() {
		go func() {
			// Даём уйти последним сообщениям.
			time.Sleep(200 * time.Millisecond)
			c.wire.close(closeDropped, reason)
			c.cancel()
		}()
	})
}

func (c *client) write(ctx context.Context) {
	defer c.cancel()
	for {
		select {
		case <-ctx.Done():
			return
		case data := <-c.queue:
			limit, cancel := context.WithTimeout(ctx, writeTimeout)
			err := c.wire.write(limit, data)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

type socket struct{ ws *websocket.Conn }

func (s socket) write(ctx context.Context, data []byte) error {
	return s.ws.Write(ctx, websocket.MessageText, data)
}

func (s socket) close(code int, reason string) {
	_ = s.ws.Close(websocket.StatusCode(code), reason)
}

// ping находит оборванные соединения: браузер отвечает сам, даже в фоновой вкладке.
func (s socket) ping(ctx context.Context, cancel context.CancelFunc) {
	defer cancel()
	ticker := time.NewTicker(pingEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			limit, stop := context.WithTimeout(ctx, writeTimeout)
			err := s.ws.Ping(limit)
			stop()
			if err != nil {
				return
			}
		}
	}
}

type inbound struct {
	K     string  `json:"k"`
	Token string  `json:"token"`
	N     int     `json:"n"`
	Step  int     `json:"step"`
	Dir   string  `json:"dir"`
	T     float64 `json:"t"`
	C     float64 `json:"c"`
	Item  string  `json:"item"`
	Text  string  `json:"text"`
	Watch bool    `json:"watch"`
	V     float64 `json:"v"`
}

type pongMsg struct {
	K   string  `json:"k"`
	C   float64 `json:"c"`
	Now float64 `json:"now"`
}

// online соединяет игрока с общим миром. Ключ входа приходит первым сообщением,
// а не в адресе, чтобы не попасть в журналы.
func (a *API) online(w http.ResponseWriter, r *http.Request) {
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return // Accept уже ответил ошибкой
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1024)

	ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
	defer cancel()
	s := socket{ws}
	c := newClient(s, cancel)

	var hello inbound
	limit, stop := context.WithTimeout(ctx, helloTimeout)
	err = wsjson.Read(limit, ws, &hello)
	stop()
	if err != nil {
		return
	}
	if hello.K == "voice" {
		a.voice(ctx, cancel, ws, hello.Token)
		return
	}
	if hello.K != "hello" {
		return
	}
	go c.write(ctx)
	go s.ping(ctx, cancel)
	if !a.enter(ctx, c, hello) {
		return
	}
	defer a.world.leave(c.id, c)

	for {
		var in inbound
		if err := wsjson.Read(ctx, ws, &in); err != nil {
			return
		}
		if !a.receive(c, in) {
			_ = ws.Close(websocket.StatusPolicyViolation, "too many messages")
			return
		}
	}
}

// enter проверяет ключ и пускает игрока в мир. При отказе сам закрывает соединение.
func (a *API) enter(ctx context.Context, c *client, hello inbound) bool {
	id, err := a.store.PlayerByToken(ctx, hello.Token)
	if errors.Is(err, errNoPlayer) {
		c.wire.close(closeDenied, "denied")
		return false
	}
	var player *Player
	if err == nil {
		player, err = a.store.Player(ctx, id)
	}
	if err != nil {
		log.Printf("online: %v", err)
		c.wire.close(int(websocket.StatusInternalError), "")
		return false
	}
	c.id = id
	if !a.world.enter(id, player, c, hello.Watch) {
		c.wire.close(closeFull, "full")
		return false
	}
	return true
}

// receive выполняет сообщение игрока. false: их слишком много.
func (a *API) receive(c *client, in inbound) bool {
	now := time.Now()
	c.allowance = min(messageBurst, c.allowance+now.Sub(c.last).Seconds()*messageRate) - 1
	c.last = now
	if c.allowance < 0 {
		return false
	}
	if in.K == "use" {
		a.help(c, in.Item)
		return true
	}
	swears := false
	a.world.with(c.id, c, func(run *runner) {
		switch in.K {
		case "ping":
			c.send(pongMsg{"pong", in.C, a.world.clock()})
		case "hop":
			a.world.hop(run, hop{in.N, in.Dir, in.T})
		case "ad":
			a.world.watchAd(run)
		case "revive":
			a.world.revive(run)
		case "quit":
			a.world.finish(run, "")
		case "watch":
			a.world.watch(run, in.Step)
		case "hit":
			a.world.hit(run, in.V, in.T)
		case "chat":
			swears = a.world.chat(run, in.Text)
		case "spawn":
			a.world.again(run)
		}
	})
	if swears {
		a.autoBan(c.id)
	}
	return true
}
