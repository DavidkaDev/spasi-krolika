package main

import "testing"

// Уровень заканчивается широкой дорогой с травой по краям, а со второго
// внутри бывают трассы только на 4, 3 и 2 полосы.
func TestLevels(t *testing.T) {
	if levelOf(-3) != 1 || levelOf(cfg.LevelRows-1) != 1 || levelOf(cfg.LevelRows) != 2 {
		t.Fatal("wrong level borders")
	}
	widths := map[int]int{}
	for seed := range uint64(20) {
		road := newRoad(seed)
		road.ensure(cfg.LevelRows * 8)
		for level := 1; level <= 8; level++ {
			start, end := highway(level)
			if lanes := end - start; (level == 1 && lanes != 6) || (level > 1 && lanes != 4) {
				t.Fatalf("level %d: %d lanes", level, lanes)
			}
			for i := start; i < end; i++ {
				if row := road.rows[i]; !row.Road || row.Dashes != (i < end-1) {
					t.Fatalf("seed %d: row %d is not a highway: %+v", seed, i, row)
				}
			}
			for _, i := range []int{start - 1, end, end + 1} {
				if road.rows[i].Road {
					t.Fatalf("seed %d: row %d must be grass", seed, i)
				}
			}
			if level == 1 {
				continue
			}
			lanes := 0
			for i := end - cfg.LevelRows + 1; i < start; i++ {
				if road.rows[i].Road {
					lanes++
				} else if lanes > 0 {
					widths[lanes]++
					lanes = 0
				}
			}
		}
	}
	// Одна полоса бывает, только если до конца уровня не хватило места.
	if widths[2] == 0 || widths[3] == 0 || widths[4] == 0 || len(widths) > 4 || widths[1] > widths[2]/2 {
		t.Fatalf("widths %v", widths)
	}
}

// Возрождение одно за забег и на первом уровне, и дальше.
func TestOneRevive(t *testing.T) {
	for _, score := range []int{0, cfg.LevelRows, 3 * cfg.LevelRows} {
		w, _ := testWorld(3)
		p := &fakePeer{}
		w.join(1, "Аня", "cap", "#ff0000", p)
		r := w.runners[1]
		r.score = score
		w.with(1, p, func(r *runner) { w.crash(r, 5) })
		if _, m := count[deadMsg](p); !m.Offer {
			t.Fatalf("score %d: no revive offered", score)
		}
		w.with(1, p, w.revive)
		if r.state != alive || r.score != score {
			t.Fatalf("score %d: state %v score %d", score, r.state, r.score)
		}
		w.with(1, p, func(r *runner) { w.crash(r, 5) })
		if n, m := count[deadMsg](p); n != 2 || m.Offer {
			t.Fatalf("score %d: second revive offered", score)
		}
		w.with(1, p, w.revive)
		if r.state != out {
			t.Fatalf("score %d: revived twice", score)
		}
	}
}
