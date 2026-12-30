package main

import (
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
		if got := cleanChat(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
	if got := cleanChat(strings.Repeat("я", 500)); len([]rune(got)) != maxChatRunes {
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
