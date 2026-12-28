package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

type response struct {
	Token  string
	Player Player
	Error  string
}

func newServer(t *testing.T, path string) http.Handler {
	t.Helper()
	store, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	world := newWorld(1, func(id int64, g Game) error { return store.SaveGame(context.Background(), id, g) })
	return newHandler(store, world, t.TempDir())
}

func call(t *testing.T, h http.Handler, method, path, token string, body any, want int) response {
	t.Helper()
	data, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(data))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != want {
		t.Fatalf("%s %s: status %d, want %d: %s", method, path, rec.Code, want, rec.Body)
	}
	var out response
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func game(n, score, carrots, ms int) Game {
	return Game{ID: fmt.Sprintf("%032x", n), Score: score, Carrots: carrots, DurationMs: ms}
}

func TestLoginAndGames(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.db")
	h := newServer(t, path)

	in := call(t, h, "POST", "/api/login", "", map[string]any{"pin": testPin, "name": "  Саша   К ", "best": 12}, 200)
	if in.Player.Name != "Саша К" || in.Player.Best != 12 || in.Player.Games != 0 {
		t.Fatalf("unexpected player %+v", in.Player)
	}

	// Меньший результат не портит рекорд, больший обновляет.
	call(t, h, "POST", "/api/games", in.Token, game(1, 5, 2, 9000), 200)
	out := call(t, h, "POST", "/api/games", in.Token, game(2, 30, 3, 20000), 200)
	if out.Player.Best != 30 || out.Player.Games != 2 || out.Player.Carrots != 5 || len(out.Player.Recent) != 2 {
		t.Fatalf("unexpected stats %+v", out.Player)
	}
	// Повторная отправка той же игры не создаёт дубль.
	if out = call(t, h, "POST", "/api/games", in.Token, game(2, 30, 3, 20000), 200); out.Player.Games != 2 {
		t.Fatalf("duplicate counted: %+v", out.Player)
	}

	// Тот же игрок с другого устройства, регистр не важен.
	again := call(t, h, "POST", "/api/login", "", map[string]any{"pin": testPin, "name": "саша к"}, 200)
	if again.Player.Best != 30 || again.Player.Name != "Саша К" || again.Token == in.Token {
		t.Fatalf("unexpected second login %+v", again)
	}
	// Первое устройство не разлогинилось, данные пережили перезапуск.
	h2 := newServer(t, path)
	if me := call(t, h2, "GET", "/api/me", in.Token, nil, 200); me.Player.Games != 2 {
		t.Fatalf("not persisted: %+v", me.Player)
	}
}

func TestPlayersAreSeparate(t *testing.T) {
	h := newServer(t, filepath.Join(t.TempDir(), "t.db"))
	a := call(t, h, "POST", "/api/login", "", map[string]any{"pin": testPin, "name": "Аня"}, 200)
	b := call(t, h, "POST", "/api/login", "", map[string]any{"pin": testPin, "name": "Боря"}, 200)
	call(t, h, "POST", "/api/games", a.Token, game(1, 9, 0, 9000), 200)
	if me := call(t, h, "GET", "/api/me", b.Token, nil, 200); me.Player.Best != 0 || me.Player.Games != 0 {
		t.Fatalf("leaked stats %+v", me.Player)
	}
}

func TestRejects(t *testing.T) {
	h := newServer(t, filepath.Join(t.TempDir(), "t.db"))
	for _, name := range []string{"", " ", "Я", strings.Repeat("а", 21), "<b>x</b>", "a\u0000b"} {
		call(t, h, "POST", "/api/login", "", map[string]any{"pin": testPin, "name": name}, 400)
	}
	in := call(t, h, "POST", "/api/login", "", map[string]any{"pin": testPin, "name": "Кот"}, 200)
	call(t, h, "POST", "/api/games", in.Token, game(1, 500, 0, 3000), 400)
	call(t, h, "POST", "/api/games", in.Token, game(2, -1, 0, 3000), 400)
	call(t, h, "POST", "/api/games", in.Token, Game{ID: "x", DurationMs: 1}, 400)
	call(t, h, "POST", "/api/games", "", game(3, 1, 0, 3000), 401)
	call(t, h, "GET", "/api/me", "wrong", nil, 401)
	call(t, h, "GET", "/api/nope", "", nil, 404)
}
