package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"
)

// Запасной путь в общий мир без WebSocket: сервер пишет сообщения строками
// в один длинный ответ, а игрок шлёт свои отдельными запросами.

// Запросы игрока могут обогнать друг друга; дальше этого числа порядок не ждём.
const maxAhead = 64

type stream struct {
	mu     sync.Mutex // порядок записи и запрет писать после выхода из обработчика
	w      http.ResponseWriter
	rc     *http.ResponseController
	closed bool

	inMu    sync.Mutex // порядок входящих
	next    int
	waiting map[int]inbound
}

var errStreamClosed = errors.New("stream closed")

func (s *stream) write(_ context.Context, data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errStreamClosed
	}
	if err := s.rc.SetWriteDeadline(time.Now().Add(writeTimeout)); err != nil {
		return err
	}
	if _, err := s.w.Write(append(data, '\n')); err != nil {
		return err
	}
	return s.rc.Flush()
}

func (s *stream) close(code int, reason string) {
	data, _ := json.Marshal(map[string]any{"k": "close", "code": code, "reason": reason})
	_ = s.write(context.Background(), data)
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
}

// lines: открытые длинные ответы по их секретному номеру.
type lines struct {
	mu   sync.Mutex
	open map[string]*client
}

func (l *lines) add(key string, c *client) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.open == nil {
		l.open = map[string]*client{}
	}
	l.open[key] = c
}

func (l *lines) get(key string) *client {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.open[key]
}

func (l *lines) remove(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.open, key)
}

func (a *API) listen(w http.ResponseWriter, r *http.Request) {
	var hello inbound
	if !read(w, r, &hello) {
		return
	}
	s := &stream{w: w, rc: http.NewResponseController(w), next: 1, waiting: map[int]inbound{}}
	// Ответ живёт, пока игрок в мире: общий предел чтения для него не годится.
	_ = s.rc.SetReadDeadline(time.Time{})
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no") // nginx должен отдавать строки сразу

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	// После выхода из обработчика писать в ответ нельзя.
	defer func() {
		s.mu.Lock()
		s.closed = true
		s.mu.Unlock()
	}()
	c := newClient(s, cancel)
	key := rand.Text()
	c.send(map[string]string{"k": "line", "id": key})
	if !a.enter(ctx, c, hello.Token) {
		return
	}
	a.lines.add(key, c)
	defer func() {
		a.lines.remove(key)
		a.world.leave(c.id, c)
	}()
	c.write(ctx)
}

// say принимает одно сообщение игрока; n по порядку, начиная с 1.
func (a *API) say(w http.ResponseWriter, r *http.Request) {
	var in struct {
		N   int     `json:"n"`
		Msg inbound `json:"msg"`
	}
	c := a.lines.get(r.PathValue("line"))
	if c == nil {
		fail(w, http.StatusGone, "Соединение закрыто")
		return
	}
	if !read(w, r, &in) {
		return
	}
	s := c.wire.(*stream)
	s.inMu.Lock()
	defer s.inMu.Unlock()
	if in.N < s.next || in.N > s.next+maxAhead {
		fail(w, http.StatusBadRequest, "Неверный номер сообщения")
		return
	}
	s.waiting[in.N] = in.Msg
	for {
		msg, ok := s.waiting[s.next]
		if !ok {
			break
		}
		delete(s.waiting, s.next)
		s.next++
		if !a.receive(c, msg) {
			c.cancel()
			break
		}
	}
	w.WriteHeader(http.StatusNoContent)
}