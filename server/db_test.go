package main

import (
	"context"
	"database/sql"
	"fmt"
	"hash/fnv"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// openTest открывает базу для теста. С TEST_DATABASE_URL те же тесты идут на PostgreSQL:
// каждому файлу соответствует своя схема.
func openTest(t *testing.T, path string) *Store {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url != "" {
		h := fnv.New64a()
		h.Write([]byte(path))
		schema := fmt.Sprintf("test_%x", h.Sum64())
		admin, err := sql.Open("pgx", url)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := admin.Exec(`CREATE SCHEMA IF NOT EXISTS ` + schema); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_, _ = admin.Exec(`DROP SCHEMA IF EXISTS ` + schema + ` CASCADE`)
			admin.Close()
		})
		sep := "?"
		if strings.Contains(url, "?") {
			sep = "&"
		}
		url += sep + "search_path=" + schema
	}
	s, err := open(url, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func TestRebind(t *testing.T) {
	if got := rebind(true, `a = ? AND b = ? OR c = ?`); got != `a = $1 AND b = $2 OR c = $3` {
		t.Fatal(got)
	}
	if got := rebind(true, `a = ?2 AND b = ?1`); got != `a = $2 AND b = $1` {
		t.Fatal(got)
	}
	if got := rebind(false, `a = ?`); got != `a = ?` {
		t.Fatal(got)
	}
}

// Две одновременные покупки не могут потратить одни и те же морковки.
func TestBuyAtOnce(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	ctx := context.Background()
	_, id, err := s.Login(ctx, "Аня", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SaveGame(ctx, id, game(1, 30, 30, 20000)); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for costume, c := range costumes {
		if c.Price > 0 {
			wg.Go(func() { _ = s.Buy(ctx, id, costume) })
		}
	}
	wg.Wait()
	p, err := s.Player(ctx, id)
	if err != nil || p.Balance < 0 || len(p.Owned) < 2 {
		t.Fatalf("player %+v %v", p, err)
	}
}

// Переезд: всё из файла SQLite попадает в PostgreSQL один раз.
func TestMoveToPostgres(t *testing.T) {
	if os.Getenv("TEST_DATABASE_URL") == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	path := filepath.Join(t.TempDir(), "old.db")
	old, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	token, id, err := old.Login(ctx, "Аня", testPin, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{
		old.SaveGame(ctx, id, game(1, 40, 60, 20000)),
		old.Buy(ctx, id, "hero"),
		old.Paint(ctx, id, "#4d9fff"),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}
	want, err := old.Player(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	old.Close()

	for range 2 { // второй запуск ничего не меняет
		s := openTest(t, path)
		got, err := s.PlayerByToken(ctx, token)
		if err != nil || got != id {
			t.Fatalf("session: %d %v", got, err)
		}
		p, err := s.Player(ctx, id)
		if err != nil || fmt.Sprintf("%+v", p) != fmt.Sprintf("%+v", want) {
			t.Fatalf("player %+v, want %+v, %v", p, want, err)
		}
		if _, _, err := s.Login(ctx, "аня", testPin, 0); err != nil {
			t.Fatal(err)
		}
		if _, fresh, err := s.Login(ctx, "Новый", testPin, 0); err != nil || fresh == id {
			t.Fatalf("new player %d %v", fresh, err)
		}
	}
}

func TestNameSuggestions(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	ctx := context.Background()
	for name, best := range map[string]int{"Саша": 5, "Санжар": 29, "Давид": 20, "a_b": 1, "acb": 2} {
		if _, _, err := s.Login(ctx, name, testPin, best); err != nil {
			t.Fatal(err)
		}
	}
	for prefix, want := range map[string]string{"СА": "Санжар Саша", "дав": "Давид", "a_": "a_b", "%": "", "я": ""} {
		got, err := s.Names(ctx, prefix)
		if err != nil || strings.Join(got, " ") != want {
			t.Fatalf("%q: %v %v", prefix, got, err)
		}
	}
}
