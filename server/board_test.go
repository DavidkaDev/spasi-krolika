package main

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
)

func TestBoard(t *testing.T) {
	store, err := openStore(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()

	if b, err := store.Board(ctx, 0); err != nil || len(b.Top) != 0 || b.You != nil {
		t.Fatalf("empty board: %+v %v", b, err)
	}

	ids := map[int]int64{}
	add := func(n, best int) {
		_, id, err := store.Login(ctx, fmt.Sprintf("Игрок %d", n), testPin, best)
		if err != nil {
			t.Fatal(err)
		}
		ids[n] = id
	}
	// 12 игроков: 120, 110, 110, 90, 80, ... 10 и новичок без результата.
	for i, best := range []int{120, 110, 110, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0} {
		add(i+1, best)
	}

	b, err := store.Board(ctx, ids[12])
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Top) != 10 || b.Top[1].Place != 2 || b.Top[2].Place != 2 || b.Top[3].Place != 4 {
		t.Fatalf("unexpected top %+v", b.Top)
	}
	if want := (BoardYou{Place: 12, Best: 10, ToNext: 10, NextPlace: 11}); *b.You != want {
		t.Fatalf("got %+v, want %+v", *b.You, want)
	}

	// После двух равных результатов следующий догоняет общее второе место.
	if b, _ = store.Board(ctx, ids[4]); *b.You != (BoardYou{Place: 4, Best: 90, ToNext: 20, NextPlace: 2}) || !b.Top[3].You {
		t.Fatalf("unexpected you %+v", *b.You)
	}
	if b, _ = store.Board(ctx, ids[1]); b.You.Place != 1 || b.You.ToNext != 0 {
		t.Fatalf("unexpected leader %+v", *b.You)
	}
	if b, _ = store.Board(ctx, ids[13]); b.You != nil {
		t.Fatalf("player without result is ranked: %+v", *b.You)
	}
}
