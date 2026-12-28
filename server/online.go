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

// client: одно соединение. Отправка идёт через очередь, чтобы медленная сеть
// одного игрока не тормозила общий мир.
type client struct {
	ws     *websocket.Conn
	queue  chan []byte
	cancel context.CancelFunc
	once   sync.Once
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
			_ = c.ws.Close(websocket.StatusCode(4000), reason)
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
			err := c.ws.Write(limit, websocket.MessageText, data)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

// ping находит оборванные соединения: браузер отвечает сам, даже в фоновой вкладке.
func (c *client) ping(ctx context.Context) {
	defer c.cancel()
	ticker := time.NewTicker(pingEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			limit, cancel := context.WithTimeout(ctx, writeTimeout)
			err := c.ws.Ping(limit)
			cancel()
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
	c := &client{ws: ws, queue: make(chan []byte, 128), cancel: cancel}

	var hello inbound
	limit, stop := context.WithTimeout(ctx, helloTimeout)
	err = wsjson.Read(limit, ws, &hello)
	stop()
	if err != nil || hello.K != "hello" {
		return
	}
	id, err := a.store.PlayerByToken(ctx, hello.Token)
	if errors.Is(err, errNoPlayer) {
		_ = ws.Close(4001, "denied")
		return
	}
	var player *Player
	if err == nil {
		player, err = a.store.Player(ctx, id)
	}
	if err != nil {
		log.Printf("online: %v", err)
		_ = ws.Close(websocket.StatusInternalError, "")
		return
	}

	go c.write(ctx)
	go c.ping(ctx)
	if !a.world.join(id, player.Name, player.Costume, player.Color, c) {
		_ = ws.Close(4002, "full")
		return
	}
	defer a.world.leave(id, c)

	allowance, last := messageBurst, time.Now()
	for {
		var in inbound
		if err := wsjson.Read(ctx, ws, &in); err != nil {
			return
		}
		now := time.Now()
		allowance = min(messageBurst, allowance+now.Sub(last).Seconds()*messageRate) - 1
		last = now
		if allowance < 0 {
			_ = ws.Close(websocket.StatusPolicyViolation, "too many messages")
			return
		}
		a.world.with(id, c, func(run *runner) {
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
			case "spawn":
				a.world.again(run)
			}
		})
	}
}
