package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Голосовой чат. Звук идёт через сервер по отдельному соединению: игроки не видят
// адресов друг друга, а медленный звук не задерживает прыжки. Сервер только
// пересылает кусочки звука и нигде их не хранит.

const (
	// Кусочек звука: 40 мс, 16 кГц, 4 бита на отсчёт и 4 байта состояния (src/voice.ts).
	voiceFrame = 324
	voiceRate  = 30.0
	voiceBurst = 60.0
	// Столько человек слышно одновременно: больше не разобрать и дорого передавать.
	maxVoices   = 6
	voicePause  = time.Second
	voiceQueue  = 50
	voiceHeader = 4
)

type voiceOut struct {
	kind websocket.MessageType
	data []byte
}

type listener struct {
	id     uint32
	player int64
	name   string
	queue  chan voiceOut
	cancel context.CancelFunc

	allowance float64
	last      time.Time
	// heard: когда этот игрок в последний раз слышал каждого говорящего.
	heard map[uint32]time.Time
	named map[uint32]bool
}

type voiceHub struct {
	mu     sync.Mutex
	lastID uint32
	all    map[int64]*listener
}

// join подключает игрока; его прежнее соединение закрывается.
func (h *voiceHub) join(player int64, name string, cancel context.CancelFunc) *listener {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.all == nil {
		h.all = map[int64]*listener{}
	}
	if old := h.all[player]; old != nil {
		old.cancel()
	}
	h.lastID++
	l := &listener{
		id: h.lastID, player: player, name: name, cancel: cancel,
		queue:     make(chan voiceOut, voiceQueue),
		allowance: voiceBurst, last: time.Now(),
		heard: map[uint32]time.Time{}, named: map[uint32]bool{},
	}
	h.all[player] = l
	return l
}

func (h *voiceHub) leave(l *listener) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.all[l.player] == l {
		delete(h.all, l.player)
	}
	for _, other := range h.all {
		delete(other.heard, l.id)
		delete(other.named, l.id)
	}
}

// kick закрывает звук игрока: он ушёл из заезда или сменил имя.
func (h *voiceHub) kick(player int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if l := h.all[player]; l != nil {
		l.cancel()
	}
}

// speak рассылает кусочек звука всем остальным.
func (h *voiceHub) speak(from *listener, frame []byte, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	from.allowance = min(voiceBurst, from.allowance+now.Sub(from.last).Seconds()*voiceRate)
	from.last = now
	if from.allowance < 1 || h.all[from.player] != from {
		return
	}
	from.allowance--

	data := binary.LittleEndian.AppendUint32(make([]byte, 0, voiceHeader+len(frame)), from.id)
	data = append(data, frame...)
	for _, l := range h.all {
		if l == from || !l.hears(from.id, now) {
			continue
		}
		if !l.named[from.id] {
			name, _ := json.Marshal(map[string]any{"id": from.id, "name": from.name})
			if !l.push(voiceOut{websocket.MessageText, name}) {
				continue
			}
			l.named[from.id] = true
		}
		l.push(voiceOut{websocket.MessageBinary, data})
	}
}

// hears оставляет говорящему место, пока он не замолчит.
func (l *listener) hears(id uint32, now time.Time) bool {
	if last, ok := l.heard[id]; !ok || now.Sub(last) > voicePause {
		busy := 0
		for other, at := range l.heard {
			if other != id && now.Sub(at) <= voicePause {
				busy++
			}
		}
		if busy >= maxVoices {
			return false
		}
	}
	l.heard[id] = now
	return true
}

// push не ждёт: опоздавший звук лучше пропустить.
func (l *listener) push(out voiceOut) bool {
	select {
	case l.queue <- out:
		return true
	default:
		return false
	}
}

// voice обслуживает соединение, которое представилось голосовым.
func (a *API) voice(ctx context.Context, cancel context.CancelFunc, ws *websocket.Conn, token string) {
	id, err := a.store.PlayerByToken(ctx, token)
	if errors.Is(err, errNoPlayer) {
		_ = ws.Close(closeDenied, "denied")
		return
	}
	var player *Player
	if err == nil {
		player, err = a.store.Player(ctx, id)
	}
	if err != nil {
		log.Printf("voice: %v", err)
		return
	}
	a.voices.serve(ctx, cancel, ws, id, player.Name)
}

// serve передаёт звук одного игрока остальным в этом чате, пока соединение живо.
func (h *voiceHub) serve(ctx context.Context, cancel context.CancelFunc, ws *websocket.Conn, id int64, name string) {
	l := h.join(id, name, cancel)
	defer h.leave(l)

	go socket{ws}.ping(ctx, cancel)
	go func() {
		defer cancel()
		for {
			select {
			case <-ctx.Done():
				return
			case out := <-l.queue:
				limit, stop := context.WithTimeout(ctx, writeTimeout)
				err := ws.Write(limit, out.kind, out.data)
				stop()
				if err != nil {
					return
				}
			}
		}
	}()
	for {
		kind, frame, err := ws.Read(ctx)
		if err != nil {
			return
		}
		if kind != websocket.MessageBinary || len(frame) != voiceFrame {
			_ = ws.Close(websocket.StatusPolicyViolation, "bad frame")
			return
		}
		h.speak(l, frame, time.Now())
	}
}
