package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestCleanChat(t *testing.T) {
	for in, want := range map[string]string{
		"  привет \n всем ":        "привет всем",
		"ты сука, понял":           "ты *** понял",
		"иди нахуй!":               "иди ***",
		"х у й тебе":               "*** тебе",
		"вот блять заебал":         "вот *** ***",
		"звони +7 707 123 45 67":   "звони ***",
		"зайди на https://a.b/c":   "зайди на ***",
		"видел плохую сухую траву": "видел плохую сухую траву",
		"скипидар, команда, небо":  "скипидар, команда, небо",
		"рубль и корабля хлеб 100": "рубль и корабля хлеб 100",
		"\u200b": "",
	} {
		if got, _ := cleanChat(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
	if got, _ := cleanChat(strings.Repeat("я", 500)); len([]rune(got)) != maxChatRunes {
		t.Errorf("long message: %d", len([]rune(got)))
	}
}

func TestChat(t *testing.T) {
	w, _ := testWorld(1)
	a, b, c := &fakePeer{}, &fakePeer{}, &fakePeer{}
	w.join(1, "Аня", "cap", "#ff0000", a)
	w.join(2, "Боря", "cap", "#ff0000", b)
	w.skip(1)
	say := func(id int64, p *fakePeer, text string) { w.with(id, p, func(r *runner) { w.chat(r, text) }) }
	say(1, a, "привет")
	if n, m := count[chatMsg](b); n != 1 || m.Lines[0].Text != "привет" || m.Lines[0].Name != "Аня" {
		t.Fatalf("%d %+v", n, m)
	}
	for range 10 {
		say(1, a, "спам")
	}
	if n, _ := count[chatMsg](b); n != int(chatBurst) {
		t.Fatalf("%d messages at once", n)
	}
	w.skip(3)
	say(2, b, "ответ")
	w.join(3, "Витя", "cap", "#ff0000", c)
	if _, m := count[chatMsg](c); len(m.Lines) != int(chatBurst)+1 {
		t.Fatalf("history %+v", m)
	}
	w.ban(1)
	if _, m := count[unchatMsg](c); len(m.IDs) != int(chatBurst) || len(w.chatLog) != 1 {
		t.Fatalf("banned messages stay: %+v", m)
	}
}

// За мат сначала предупреждение, потом бан. Обычные слова, ссылки и роли бан не дают.
func TestSwearing(t *testing.T) {
	w, _ := testWorld(1)
	say := func(id int64, p *fakePeer, text string) (ban bool) {
		w.skip(3)
		w.with(id, p, func(r *runner) { ban = w.chat(r, text) })
		return
	}
	a, d := &fakePeer{}, &fakePeer{}
	w.enter(1, &Player{Name: "Аня", Costume: "cap", Color: "#ff0000"}, a, false)
	w.enter(2, &Player{Name: "Зам", Costume: "cap", Color: "#ff0000", Role: roleDeputy}, d, false)
	for _, text := range []string{"привет", "https://a.b/c", "+7 707 123 45 67", "сухая команда"} {
		if say(1, a, text) || w.swears[1] != 0 {
			t.Fatalf("%q is not swearing", text)
		}
	}
	if say(1, a, "ты сука") {
		t.Fatal("banned without a warning")
	}
	if _, m := count[noHelpMsg](a); m.K != "slow" || !strings.Contains(m.Text, "бан") {
		t.Fatalf("no warning: %+v", m)
	}
	if say(1, a, "ладно") || !say(1, a, "х у й") {
		t.Fatal("must be banned for the second time only")
	}
	for range 3 {
		if say(2, d, "ты сука") {
			t.Fatal("deputy banned automatically")
		}
	}
}

func TestAutoBan(t *testing.T) {
	store := openTest(t, filepath.Join(t.TempDir(), "t.db"))
	world := newWorld(1, func(int64, Game) error { return nil })
	a := &API{store: store, world: world}
	h := newHandler(store, world, t.TempDir())
	bad := call(t, h, "POST", "/api/login", "", login("Вредина", testPin), 200)
	id, err := store.PlayerByToken(t.Context(), bad.Token)
	if err != nil {
		t.Fatal(err)
	}
	p := &fakePeer{}
	world.join(id, "Вредина", "cap", "#ff0000", p)
	a.autoBan(id)
	if p.dropped != "banned" {
		t.Fatalf("still in the game: %q", p.dropped)
	}
	call(t, h, "GET", "/api/me", bad.Token, nil, 401)
	raw(t, h, "/api/login", login("Вредина", testPin), 403)
}
