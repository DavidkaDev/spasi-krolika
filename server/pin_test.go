package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const testPin = "2580"

func login(name, pin string) map[string]any { return map[string]any{"name": name, "pin": pin} }

// raw отправляет запрос без входа и возвращает тело ответа.
func raw(t *testing.T, h http.Handler, path string, body any, want int) string {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", path, bytes.NewReader(data)))
	if w.Code != want {
		t.Fatalf("%s: status %d, want %d: %s", path, w.Code, want, w.Body)
	}
	return w.Body.String()
}

func TestPinProtectsAccount(t *testing.T) {
	h := newServer(t, filepath.Join(t.TempDir(), "t.db"))
	for _, pin := range []string{"", "123", "12345", "12a4", "１２３５", "0000", "1234", "9876"} {
		call(t, h, "POST", "/api/login", "", login("Аня", pin), 400)
	}
	exists := func(name string) bool {
		return strings.Contains(raw(t, h, "/api/name", map[string]string{"name": name}, 200), "true")
	}
	if exists("Аня") {
		t.Fatal("name must be free")
	}
	in := call(t, h, "POST", "/api/login", "", login("Аня", testPin), 200)
	if !exists("аня") {
		t.Fatal("name must be taken")
	}
	raw(t, h, "/api/name", map[string]string{"name": "!"}, 400)
	if !in.Player.HasPin {
		t.Fatal("pin is not reported")
	}
	call(t, h, "POST", "/api/login", "", login("аня", "2581"), 403)
	call(t, h, "POST", "/api/login", "", map[string]any{"name": "Аня"}, 400)
	// Чужая попытка не портит рекорд и не мешает хозяину.
	call(t, h, "POST", "/api/login", "", map[string]any{"name": "Аня", "pin": "2581", "best": 500}, 403)
	if ok := call(t, h, "POST", "/api/login", "", login("аня", testPin), 200); ok.Player.Best != 0 {
		t.Fatalf("best changed by a stranger: %d", ok.Player.Best)
	}
}

func TestPinGuessingIsLocked(t *testing.T) {
	store, err := openStore(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()
	token, id, err := store.Login(ctx, "Аня", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}

	// Одновременные запросы не дают больше попыток, чем разрешено.
	var wg sync.WaitGroup
	var mu sync.Mutex
	wrong := 0
	for range 12 {
		wg.Go(func() {
			if _, _, err := store.Login(ctx, "Аня", "7391", 0); errors.Is(err, errBadPin) {
				mu.Lock()
				wrong++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if wrong != freeAttempts-1 {
		t.Fatalf("%d open attempts", wrong)
	}
	// Теперь закрыто даже для верного PIN, но вошедшее устройство играет дальше.
	var locked lockedError
	if _, _, err := store.Login(ctx, "Аня", testPin, 0); !errors.As(err, &locked) || locked.wait > time.Minute {
		t.Fatalf("not locked: %v", err)
	}
	if got, err := store.PlayerByToken(ctx, token); err != nil || got != id {
		t.Fatalf("session lost: %v", err)
	}

	unlock := func() {
		if _, err := store.db.Exec(`UPDATE players SET pin_locked_until = 0`); err != nil {
			t.Fatal(err)
		}
	}
	unlock()
	// Следующая ошибка запирает сразу и вдвое дольше.
	if _, _, err := store.Login(ctx, "Аня", "7391", 0); !errors.As(err, &locked) || locked.wait != 2*time.Minute {
		t.Fatalf("lock did not grow: %v", err)
	}
	unlock()
	if _, _, err := store.Login(ctx, "Аня", testPin, 0); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.Login(ctx, "Аня", "7391", 0); !errors.Is(err, errBadPin) {
		t.Fatalf("counter was not reset: %v", err)
	}
	if lockFor(1000) != maxLock {
		t.Fatalf("lock limit %v", lockFor(1000))
	}
}

// Аккаунт, созданный до PIN: по одному имени больше не войти, PIN задаёт вошедшее устройство.
func TestOldAccountGetsPin(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schema + `
		INSERT INTO players (id, name, name_key, best, created_at) VALUES (1, 'Саша', 'саша', 7, 1);
		INSERT INTO sessions VALUES ('phone', 1, 1), ('laptop', 1, 1);
		INSERT INTO games VALUES ('a', 1, 7, 15, 9000, 1);`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	h := newServer(t, path)
	call(t, h, "POST", "/api/login", "", login("Саша", testPin), 409)
	raw(t, h, "/api/name", map[string]string{"name": "саша"}, 409)
	me := call(t, h, "GET", "/api/me", "phone", nil, 200)
	if me.Player.HasPin || me.Player.Best != 7 || me.Player.Balance != 15 || me.Player.Costume != "classic" {
		t.Fatalf("unexpected player %+v", me.Player)
	}
	call(t, h, "POST", "/api/pin", "", map[string]string{"pin": testPin}, 401)
	call(t, h, "POST", "/api/pin", "phone", map[string]string{"pin": "1111"}, 400)
	if me = call(t, h, "POST", "/api/pin", "phone", map[string]string{"pin": testPin}, 200); !me.Player.HasPin {
		t.Fatal("pin not set")
	}
	// Другие устройства должны войти заново, уже с PIN.
	call(t, h, "GET", "/api/me", "laptop", nil, 401)
	call(t, h, "GET", "/api/me", "phone", nil, 200)
	if in := call(t, h, "POST", "/api/login", "", login("Саша", testPin), 200); in.Player.Best != 7 {
		t.Fatalf("unexpected player %+v", in.Player)
	}
}

func TestAddressLimit(t *testing.T) {
	r := httptest.NewRequest("POST", "/api/login", nil)
	r.RemoteAddr = "127.0.0.1:5000"
	if got := address(r); got != "" {
		t.Fatalf("unknown address %q", got)
	}
	r.Header.Set("X-Forwarded-For", "1.1.1.1, 203.0.113.7")
	if got := address(r); got != "203.0.113.7" {
		t.Fatalf("behind nginx %q", got)
	}
	r.RemoteAddr = "198.51.100.2:5000"
	if got := address(r); got != "198.51.100.2" {
		t.Fatalf("header of a stranger is trusted: %q", got)
	}

	var l limiter
	for range addressErrors {
		if l.blocked("a") {
			t.Fatal("blocked too early")
		}
		l.fail("a")
		l.fail("")
	}
	if !l.blocked("a") || l.blocked("b") || l.blocked("") {
		t.Fatal("wrong address blocked")
	}
	l.since = l.since.Add(-addressWindow - time.Second)
	if l.blocked("a") {
		t.Fatal("block must expire")
	}
}
