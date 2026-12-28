package main

import (
	"path/filepath"
	"slices"
	"testing"
)

func item(id string) map[string]string { return map[string]string{"costume": id} }

func TestShop(t *testing.T) {
	h := newServer(t, filepath.Join(t.TempDir(), "t.db"))
	in := call(t, h, "POST", "/api/login", "", map[string]any{"pin": testPin, "name": "Аня"}, 200)
	if in.Player.Costume != "classic" || in.Player.Balance != 0 || !slices.Equal(in.Player.Owned, []string{"classic"}) {
		t.Fatalf("unexpected new player %+v", in.Player)
	}

	call(t, h, "POST", "/api/games", in.Token, game(1, 20, 12, 20000), 200)
	call(t, h, "POST", "/api/buy", in.Token, item("builder"), 409)
	call(t, h, "POST", "/api/buy", in.Token, item("nope"), 400)
	call(t, h, "POST", "/api/buy", "", item("cap"), 401)
	call(t, h, "POST", "/api/costume", in.Token, item("king"), 409)

	out := call(t, h, "POST", "/api/buy", in.Token, item("cap"), 200)
	if out.Player.Balance != 2 || out.Player.Costume != "cap" || out.Player.Carrots != 12 {
		t.Fatalf("unexpected purchase %+v", out.Player)
	}
	// Повторная покупка не списывает морковки ещё раз.
	if out = call(t, h, "POST", "/api/buy", in.Token, item("cap"), 200); out.Player.Balance != 2 || len(out.Player.Owned) != 2 {
		t.Fatalf("charged twice %+v", out.Player)
	}
	call(t, h, "POST", "/api/costume", in.Token, item("classic"), 200)
	if out = call(t, h, "POST", "/api/costume", in.Token, item("cap"), 200); out.Player.Costume != "cap" {
		t.Fatalf("not worn %+v", out.Player)
	}
}

func TestPaint(t *testing.T) {
	h := newServer(t, filepath.Join(t.TempDir(), "t.db"))
	in := call(t, h, "POST", "/api/login", "", login("Аня", testPin), 200)
	if in.Player.Color != "#fbf7f0" {
		t.Fatalf("default color %q", in.Player.Color)
	}
	for _, bad := range []string{"", "red", "#fff", "#12345g", "#123456;"} {
		call(t, h, "POST", "/api/color", in.Token, map[string]string{"color": bad}, 400)
	}
	out := call(t, h, "POST", "/api/color", in.Token, map[string]string{"color": "#3355ff"}, 200)
	if out.Player.Color != "#3355ff" || out.Player.Balance != 0 {
		t.Fatalf("not painted %+v", out.Player)
	}
}
