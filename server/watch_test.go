package main

import "testing"

// Посмотреть на других можно прямо из меню: свой кролик при этом не появляется.
func TestWatchFromMenu(t *testing.T) {
	w, s := testWorld(1)
	a, b := &fakePeer{}, &fakePeer{}
	w.enter(1, &Player{Name: "Аня", Costume: "cap", Color: "#ff0000", Best: 40}, a, false)
	w.enter(2, &Player{Name: "Боря", Costume: "cap", Color: "#ff0000"}, b, true)
	if n, m := count[viewMsg](b); n != 1 || m.Name != "Аня" || m.Best != 40 || len(m.Rows) == 0 {
		t.Fatalf("%d %+v", n, m)
	}
	if n, _ := count[spawnMsg](b); n != 0 || w.runners[2].state != out {
		t.Fatal("watcher got a rabbit")
	}
	w.skip(1)
	w.with(2, b, w.again)
	if n, _ := count[spawnMsg](b); n != 1 {
		t.Fatal("cannot start playing")
	}
	w.saves.Wait()
	if len(s.games) != 0 {
		t.Fatal("watching was saved as a game")
	}
}
