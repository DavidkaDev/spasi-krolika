package main

import (
	_ "embed"
	"encoding/json"
	"math"
	"math/rand/v2"
	"slices"
)

// Правила дороги общие для сервера и игры: игра импортирует этот же файл.
//
//go:embed balance.json
var balanceJSON []byte

type size struct{ Length, Width float64 }

var cfg = func() (c struct {
	Tile, HopTime, RabbitHalfX, RabbitHalfZ    float64
	MaxCol, RowsBehind, HardestRow             int
	SpeedMin, SpeedMax, SpeedBonus             float64
	LanesEasy, LanesHard, GapBase, GapPerSpeed float64
	GapExtraEasy, GapExtraHard, LaneHalf       float64
	CarrotChance, ReviveSeconds, TreeChance    float64
	MaxRevives                                 int
	LevelRows, HighwayLanes                    int
	LaterLanes                                 []int
	WideLanes, SlopeRows                       int
	WideSpeed                                  float64
	Vehicles                                   map[string]size
}) {
	if err := json.Unmarshal(balanceJSON, &c); err != nil {
		panic(err)
	}
	return c
}()

type Vehicle struct {
	Kind  string  `json:"kind"`
	Paint int     `json:"paint"`
	X     float64 `json:"x"`

	halfLength, halfWidth float64
}

type Tree struct {
	Col     int     `json:"col"`
	Variant int     `json:"variant"`
	Turn    float64 `json:"turn"`
	Scale   float64 `json:"scale"`
}

// Row описывает ряд целиком. Машина в момент t стоит в точке X + Velocity*t по кругу,
// поэтому движение машин по сети не передаётся.
type Row struct {
	Index    int       `json:"index"`
	Road     bool      `json:"road"`
	Dashes   bool      `json:"dashes"`
	Velocity float64   `json:"velocity"`
	Vehicles []Vehicle `json:"vehicles"`
	Trees    []Tree    `json:"trees"`
	Carrot   *int      `json:"carrot"`
	// Slope: ряд на спуске. Кролик сбегает по нему сам, остановиться там нельзя.
	Slope bool `json:"slope,omitempty"`

	blocked map[int]bool
	// carrotBack: когда съеденная морковка вырастет снова; 0, если она на месте.
	carrotBack float64
}

// Road строит бесконечную дорогу ряд за рядом. Те же правила в src/road.ts.
type Road struct {
	rnd                 *rand.Rand
	rows                map[int]*Row
	next                int
	roadLeft, grassLeft int
	pathCol             int
	// wide: строится большая дорога, машины на ней медленнее.
	wide bool
	// slopes: уровни заканчиваются снежным спуском. Задаётся до первого ряда.
	slopes bool
}

func newRoad(seed uint64) *Road {
	return &Road{rnd: rand.New(rand.NewPCG(seed, 1)), rows: map[int]*Row{}, next: -cfg.RowsBehind}
}

func (r *Road) between(lo, hi float64) float64 { return lo + r.rnd.Float64()*(hi-lo) }
func (r *Road) intBetween(lo, hi int) int      { return lo + r.rnd.IntN(hi-lo+1) }
func lerp(a, b, t float64) float64             { return a + (b-a)*t }
func round3(v float64) float64                 { return math.Round(v*1000) / 1000 }

func difficulty(index int) float64 {
	return min(1, max(0, float64(index)/float64(cfg.HardestRow)))
}

// levelOf: уровень, которому принадлежит ряд. Первый начинается у старта.
func levelOf(row int) int { return max(0, row)/cfg.LevelRows + 1 }

// highway: ряды [start, end) дороги, которой заканчивается уровень. На первом она самая большая.
func highway(level int) (start, end int) {
	end = level*cfg.LevelRows - 1
	if level == 1 {
		return end - cfg.HighwayLanes, end
	}
	return end - slices.Max(cfg.LaterLanes), end
}

// highway учитывает спуск: зимой он стоит между большой дорогой и новым уровнем.
func (r *Road) highway(level int) (start, end int) {
	start, end = highway(level)
	if r.slopes {
		start, end = start-cfg.SlopeRows, end-cfg.SlopeRows
	}
	return start, end
}

// slopeEnd: если с этого ряда начинается спуск, возвращает первый ряд нового уровня.
func (r *Road) slopeEnd(index int) (int, bool) {
	if !r.slopes || index < 0 {
		return 0, false
	}
	level := levelOf(index)
	_, top := r.highway(level)
	return level * cfg.LevelRows, index == top
}

func (r *Road) ensure(last int) {
	for ; r.next <= last; r.next++ {
		r.rows[r.next] = r.build(r.next)
	}
}

func (r *Road) build(index int) *Row {
	row := &Row{Index: index, Vehicles: []Vehicle{}, Trees: []Tree{}, blocked: map[int]bool{}}
	if index > 2 {
		// Конец уровня: трава, широкая дорога, трава, а следующий ряд уже новый уровень.
		level := levelOf(index)
		start, end := r.highway(level)
		row.Slope = index > end
		if index == start-1 || index >= end || index%cfg.LevelRows == 0 {
			r.roadLeft, r.grassLeft = 0, 1
		} else if index >= start {
			r.roadLeft, r.wide = end-index, true
		} else if r.roadLeft == 0 && r.grassLeft == 0 {
			var lanes int
			if level > 1 {
				lanes = cfg.LaterLanes[r.rnd.IntN(len(cfg.LaterLanes))]
			} else {
				lanes = r.intBetween(1, int(math.Round(lerp(cfg.LanesEasy, cfg.LanesHard, difficulty(index)))))
			}
			r.roadLeft, r.grassLeft = min(start-1-index, lanes), r.intBetween(1, 2)
			r.wide = r.roadLeft >= cfg.WideLanes
		}
		if r.roadLeft > 0 {
			row.Road = true
			r.roadLeft--
		} else {
			r.grassLeft--
		}
	}
	if row.Road {
		r.fillRoad(row)
	} else {
		r.fillGrass(row)
	}

	if index > 1 && !row.Slope && r.rnd.Float64() < cfg.CarrotChance {
		free := []int{}
		for c := -cfg.MaxCol + 1; c < cfg.MaxCol; c++ {
			if !row.blocked[c] {
				free = append(free, c)
			}
		}
		col := free[r.rnd.IntN(len(free))]
		row.Carrot = &col
	}
	return row
}

func (r *Road) fillGrass(row *Row) {
	index := row.Index
	// Проход плавно смещается, а клетки между старой и новой колонкой остаются свободными.
	from := r.pathCol
	if index > 0 {
		r.pathCol = min(cfg.MaxCol-1, max(-cfg.MaxCol+1, from+r.intBetween(-2, 2)))
	}
	lo, hi := min(from, r.pathCol), max(from, r.pathCol)
	_, top := r.slopeEnd(index)
	clear := row.Slope || top || (index >= 0 && index <= 2) || index%cfg.LevelRows == 0

	for col := -15; col <= 15; col++ {
		outside := col < -cfg.MaxCol || col > cfg.MaxCol
		chance := cfg.TreeChance
		if outside {
			chance = 0.5
		} else if (col >= lo && col <= hi) || clear {
			chance = 0
		}
		if index < 0 {
			chance = 0
			if outside || index < -3 {
				chance = 0.75
			}
		}
		if r.rnd.Float64() >= chance {
			continue
		}
		row.Trees = append(row.Trees, Tree{
			Col: col, Variant: []int{0, 1, 1, 2}[r.rnd.IntN(4)],
			Turn: round3(r.between(0, 2*math.Pi)), Scale: round3(r.between(0.85, 1.1)),
		})
		if !outside {
			row.blocked[col] = true
		}
	}
}

func (r *Road) fillRoad(row *Row) {
	d := difficulty(row.Index)
	// Разметка нужна только между двумя полосами одной дороги.
	row.Dashes = r.roadLeft > 0
	speed := round3(r.between(cfg.SpeedMin, cfg.SpeedMax) + d*cfg.SpeedBonus)
	row.Velocity = speed
	if r.wide {
		// Просветы остаются как у быстрых машин, поэтому большую дорогу можно пройти.
		row.Velocity = round3(speed * cfg.WideSpeed)
	}
	if r.rnd.IntN(2) == 0 {
		row.Velocity = -row.Velocity
	}

	kinds := []string{"car", "car", "taxi", "van", "truck", "bus"}
	if speed > 9 {
		kinds = []string{"car", "sport", "sport", "taxi", "van"}
	}
	minGap := cfg.GapBase + speed*cfg.GapPerSpeed
	extra := lerp(cfg.GapExtraEasy, cfg.GapExtraHard, d)
	loop := cfg.LaneHalf * 2
	shift := r.between(0, loop)
	for cursor := 0.0; ; {
		kind := kinds[r.rnd.IntN(len(kinds))]
		length := cfg.Vehicles[kind].Length
		if cursor+length+minGap > loop {
			return
		}
		row.Vehicles = append(row.Vehicles, Vehicle{
			Kind: kind, Paint: r.rnd.IntN(60), X: round3(math.Mod(cursor+length/2+shift, loop) - cfg.LaneHalf),
			halfLength: length / 2, halfWidth: cfg.Vehicles[kind].Width / 2,
		})
		cursor += length + minGap + r.between(0, extra)
	}
}

func (r *Road) isBlocked(col, index int) bool {
	row := r.rows[index]
	return col < -cfg.MaxCol || col > cfg.MaxCol || row == nil || row.Slope || row.blocked[col]
}

// vehicleX: где машина в момент t. Она ездит по кругу от -LaneHalf до +LaneHalf.
func vehicleX(x0, velocity, t float64) float64 {
	loop := cfg.LaneHalf * 2
	x := math.Mod(x0+velocity*t+cfg.LaneHalf, loop)
	if x < 0 {
		x += loop
	}
	return x - cfg.LaneHalf
}

// hitSlack: на столько сервер добрее игры. Из-за задержки сети он видит кролика чуть не там,
// где игрок, и касание по краю засчитывает только сама игра (World.hit).
const hitSlack = 0.35

// hit возвращает скорость машины, которая в момент t касается кролика в точке (x, z).
func (r *Road) hit(x, z, t float64) (float64, bool) {
	near := int(math.Round(-z / cfg.Tile))
	for i := near - 1; i <= near+1; i++ {
		row := r.rows[i]
		if row == nil || !row.Road {
			continue
		}
		dz := math.Abs(z + float64(i)*cfg.Tile)
		for _, v := range row.Vehicles {
			if dz < v.halfWidth+cfg.RabbitHalfZ-hitSlack &&
				math.Abs(x-vehicleX(v.X, row.Velocity, t)) < v.halfLength+cfg.RabbitHalfX-hitSlack {
				return row.Velocity, true
			}
		}
	}
	return 0, false
}

// safeSpot: ближайшая свободная клетка на траве, сначала позади, чтобы не дарить ряды.
func (r *Road) safeSpot(col, index int) (int, int) {
	for _, step := range []int{-1, 1} {
		for i := index; r.rows[i] != nil; i += step {
			if r.rows[i].Road {
				continue
			}
			if c, ok := r.freeCol(col, i); ok {
				return c, i
			}
		}
	}
	return 0, 0
}

// freeCol: ближайшая к col свободная клетка ряда.
func (r *Road) freeCol(col, index int) (int, bool) {
	for d := 0; d <= cfg.MaxCol*2; d++ {
		for _, c := range []int{col - d, col + d} {
			if !r.isBlocked(c, index) {
				return c, true
			}
		}
	}
	return 0, false
}
