package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestRudeNames(t *testing.T) {
	for _, name := range []string{"Хуй", "xyй", "п и з д а", "Бля", "ебaн", "долбоёб", "СУКА", "сука 5", "мудак", "Fuck_You", "Пидор"} {
		if !rude(name) {
			t.Errorf("%q must be rude", name)
		}
	}
	for _, name := range []string{"Аня", "Санжар", "Давид", "Себастьян", "Хулиган", "Небо", "Хлеб", "Глеб", "Учебник", "Барсук", "Сукачёв",
		"Мандарин", "Команда", "Худайберген", "Ребус", "Рубля", "Сабля", "Корабля", "Победа", "Tenzo", "Ibrahim", "Alibek", "Bekzat", "Нургуль", "Хуан"} {
		if rude(name) {
			t.Errorf("%q is a normal name", name)
		}
	}
}

func TestBan(t *testing.T) {
	admins["хозяин"] = true
	defer delete(admins, "хозяин")
	store := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	world := newWorld(1, func(id int64, g Game) error { return store.SaveGame(context.Background(), id, g) })
	h := newHandler(store, world, t.TempDir())

	boss := call(t, h, "POST", "/api/login", "", login("Хозяин", testPin), 200)
	bad := call(t, h, "POST", "/api/login", "", login("Вредина", testPin), 200)
	if boss.Player.Role != roleAdmin || bad.Player.Role != "" {
		t.Fatal("wrong admin")
	}
	call(t, h, "POST", "/api/games", bad.Token, game(1, 20, 12, 20000), 200)
	id, err := store.PlayerByToken(t.Context(), bad.Token)
	if err != nil {
		t.Fatal(err)
	}
	p := &fakePeer{}
	world.join(id, "Вредина", "classic", "#ffffff", p)

	ban := func(name string, on bool) map[string]any { return map[string]any{"name": name, "on": on} }
	call(t, h, "POST", "/api/ban", bad.Token, ban("Хозяин", true), 403)
	call(t, h, "POST", "/api/bans", bad.Token, nil, 403)
	call(t, h, "POST", "/api/ban", "", ban("Вредина", true), 401)
	call(t, h, "POST", "/api/ban", boss.Token, ban("Хозяин", true), 409)
	call(t, h, "POST", "/api/ban", boss.Token, ban("Никто", true), 404)
	call(t, h, "POST", "/api/ban", boss.Token, ban(" вредина ", true), 200)
	call(t, h, "POST", "/api/ban", boss.Token, ban("Вредина", true), 200)

	if p.dropped != "banned" {
		t.Fatalf("still in the game: %q", p.dropped)
	}
	world.saves.Wait()
	call(t, h, "GET", "/api/me", bad.Token, nil, 401)
	if msg := raw(t, h, "/api/login", login("Вредина", testPin), 403); !strings.Contains(msg, "забанили") {
		t.Fatal(msg)
	}
	if b, err := store.Board(t.Context(), 0); err != nil || len(b.Top) != 0 {
		t.Fatalf("banned player on the board: %+v %v", b, err)
	}
	if names, err := store.Banned(t.Context()); err != nil || len(names) != 1 || names[0] != "Вредина" {
		t.Fatalf("%v %v", names, err)
	}
	call(t, h, "POST", "/api/ban", boss.Token, ban("Вредина", false), 200)
	call(t, h, "GET", "/api/me", bad.Token, nil, 200)
	raw(t, h, "/api/login", login("Сука", testPin), 400)
}

func TestDeputies(t *testing.T) {
	admins["хозяин"] = true
	defer delete(admins, "хозяин")
	store := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	h := newHandler(store, newWorld(1, func(id int64, g Game) error { return nil }), t.TempDir())
	boss := call(t, h, "POST", "/api/login", "", login("Хозяин", testPin), 200)
	dep := call(t, h, "POST", "/api/login", "", login("Зам", testPin), 200)
	call(t, h, "POST", "/api/login", "", login("Зам Два", testPin), 200)
	kid := call(t, h, "POST", "/api/login", "", login("Игрок", testPin), 200)
	who := func(name string, on bool) map[string]any { return map[string]any{"name": name, "on": on} }

	call(t, h, "POST", "/api/deputy", kid.Token, who("Игрок", true), 403)
	call(t, h, "POST", "/api/deputy", boss.Token, who("Хозяин", true), 409)
	call(t, h, "POST", "/api/deputy", boss.Token, who("Зам", true), 200)
	call(t, h, "POST", "/api/deputy", boss.Token, who("Зам Два", true), 200)
	if me := call(t, h, "GET", "/api/me", dep.Token, nil, 200); me.Player.Role != roleDeputy {
		t.Fatalf("role %q", me.Player.Role)
	}
	// Заместитель банит игроков, но не админа, не другого заместителя и никого не назначает.
	call(t, h, "POST", "/api/deputy", dep.Token, who("Игрок", true), 403)
	call(t, h, "POST", "/api/ban", dep.Token, who("Хозяин", true), 409)
	call(t, h, "POST", "/api/ban", dep.Token, who("Зам Два", true), 409)
	call(t, h, "POST", "/api/ban", dep.Token, who("Игрок", true), 200)
	call(t, h, "GET", "/api/me", kid.Token, nil, 401)
	call(t, h, "POST", "/api/deputy", boss.Token, who("Игрок", true), 409)
	// Снятый заместитель больше не банит, забаненный перестаёт быть заместителем.
	call(t, h, "POST", "/api/deputy", boss.Token, who("Зам", false), 200)
	call(t, h, "POST", "/api/ban", dep.Token, who("Игрок", false), 403)
	call(t, h, "POST", "/api/ban", boss.Token, who("Зам Два", true), 200)
	if names, err := store.Deputies(t.Context()); err != nil || len(names) != 0 {
		t.Fatalf("%v %v", names, err)
	}
}

func TestFakeAdmin(t *testing.T) {
	admins["админ даня"] = true
	defer delete(admins, "админ даня")
	h := newHandler(openTest(t, filepath.Join(t.TempDir(), "t.db")), newWorld(1, func(id int64, g Game) error { return nil }), t.TempDir())
	for _, name := range []string{"Админ", "ADMIN", "А д м и н", "Главный админ"} {
		raw(t, h, "/api/login", login(name, testPin), 400)
	}
	call(t, h, "POST", "/api/login", "", login("Админ Даня", testPin), 200)
}
