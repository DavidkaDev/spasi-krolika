package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestVoiceSocket(t *testing.T) {
	store := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	world := newWorld(1, func(int64, Game) error { return nil })
	srv := httptest.NewServer(newHandler(store, world, t.TempDir()))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	dial := func(token string) *websocket.Conn {
		ws, _, err := websocket.Dial(ctx, strings.Replace(srv.URL, "http", "ws", 1)+"/api/online", nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := wsjson.Write(ctx, ws, map[string]any{"k": "voice", "token": token}); err != nil {
			t.Fatal(err)
		}
		return ws
	}

	if _, _, err := dial("wrong").Read(ctx); websocket.CloseStatus(err) != closeDenied {
		t.Fatalf("wrong token: %v", err)
	}

	anya, _, err := store.Login(ctx, "Аня", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}
	petya, _, err := store.Login(ctx, "Петя", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}
	from, to := dial(anya), dial(petya)
	frame := bytes.Repeat([]byte{7}, voiceFrame)
	// Петя мог ещё не войти, поэтому говорим, пока он не услышит.
	go func() {
		for ctx.Err() == nil {
			if from.Write(ctx, websocket.MessageBinary, frame) != nil {
				return
			}
			time.Sleep(40 * time.Millisecond)
		}
	}()
	kind, data, err := to.Read(ctx)
	var who struct {
		ID   uint32 `json:"id"`
		Name string `json:"name"`
	}
	if err != nil || kind != websocket.MessageText || json.Unmarshal(data, &who) != nil || who.Name != "Аня" {
		t.Fatalf("name: %v %s %v", kind, data, err)
	}
	kind, data, err = to.Read(ctx)
	if err != nil || kind != websocket.MessageBinary || binary.LittleEndian.Uint32(data) != who.ID || !bytes.Equal(data[voiceHeader:], frame) {
		t.Fatalf("sound: %v %d %v", kind, len(data), err)
	}

	// Кусочек неверного размера закрывает соединение.
	_ = to.Write(ctx, websocket.MessageBinary, []byte{1, 2, 3})
	for {
		if _, _, err := to.Read(ctx); err != nil {
			if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
				t.Fatalf("bad frame: %v", err)
			}
			break
		}
	}
}

func TestVoiceLimits(t *testing.T) {
	var hub voiceHub
	now := time.Now()
	ear := hub.join(100, "Слушатель", func() {})
	count := func() (n int) {
		for {
			select {
			case out := <-ear.queue:
				if out.kind == websocket.MessageBinary {
					n++
				}
			default:
				return n
			}
		}
	}

	var speakers []*listener
	for i := range int64(maxVoices + 1) {
		speakers = append(speakers, hub.join(i, "Игрок", func() {}))
	}
	for _, s := range speakers {
		hub.speak(s, make([]byte, voiceFrame), now)
	}
	if n := count(); n != maxVoices {
		t.Fatalf("heard %d voices", n)
	}
	// Когда остальные замолчали, слышно и седьмого.
	now = now.Add(2 * voicePause)
	hub.speak(speakers[maxVoices], make([]byte, voiceFrame), now)
	if n := count(); n != 1 {
		t.Fatalf("late voice: %d", n)
	}

	// Поток быстрее настоящей речи обрезается.
	now = now.Add(time.Minute)
	total := 0
	for range 500 {
		hub.speak(speakers[0], make([]byte, voiceFrame), now)
		total += count()
	}
	if total != voiceBurst {
		t.Fatalf("flood: %d", total)
	}

	// Новое соединение того же игрока заменяет старое.
	closed := false
	old := hub.join(200, "Гость", func() { closed = true })
	hub.join(200, "Гость", func() {})
	if !closed {
		t.Fatal("old connection is still open")
	}
	hub.leave(old)
	if hub.all[200] == nil {
		t.Fatal("old connection removed the new one")
	}
}
