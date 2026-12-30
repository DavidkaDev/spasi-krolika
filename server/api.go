package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxScore = 100_000
	// Прыжок длится 150 мс, поэтому быстрее ряды проходить нельзя (с небольшим запасом).
	minMsPerRow = 140
	maxDuration = 24 * 60 * 60 * 1000
)

var (
	nameRe = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} _-]*$`)
	idRe   = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

type API struct {
	store *Store
	world *World
	// logins ограничивает подбор PIN с одного адреса.
	logins limiter
	// lines: игроки общего мира, до которых не доходит WebSocket.
	lines lines
	// voices: голосовой чат общего мира.
	voices voiceHub
}

func (a *API) Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/name", a.name)
	mux.HandleFunc("POST /api/names", a.names)
	mux.HandleFunc("POST /api/login", a.login)
	mux.HandleFunc("POST /api/pin", a.auth(a.setPin))
	mux.HandleFunc("GET /api/me", a.auth(a.me))
	mux.HandleFunc("POST /api/games", a.auth(a.saveGame))
	mux.HandleFunc("GET /api/board", a.board)
	mux.HandleFunc("GET /api/online", a.online)
	mux.HandleFunc("POST /api/live", a.listen)
	mux.HandleFunc("POST /api/live/{line}", a.say)
	mux.HandleFunc("POST /api/buy", a.auth(a.costume(a.store.Buy)))
	mux.HandleFunc("POST /api/helper", a.auth(a.buyHelper))
	mux.HandleFunc("POST /api/bans", a.auth(a.bans))
	mux.HandleFunc("POST /api/deputy", a.auth(a.deputy))
	mux.HandleFunc("POST /api/ban", a.auth(a.ban))
	mux.HandleFunc("POST /api/color", a.auth(a.color))
	mux.HandleFunc("POST /api/costume", a.auth(a.costume(a.store.Wear)))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		fail(w, http.StatusNotFound, "Нет такого адреса")
	})
}

// cleanName убирает лишние пробелы и проверяет имя.
func cleanName(raw string) (string, bool) {
	name := strings.Join(strings.Fields(raw), " ")
	n := utf8.RuneCountInString(name)
	return name, n >= 2 && n <= 20 && nameRe.MatchString(name)
}

// name отвечает, занято ли имя: от этого зависит, придумать PIN или ввести свой.
func (a *API) name(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	if !read(w, r, &in) {
		return
	}
	name, ok := cleanName(in.Name)
	if !ok {
		fail(w, http.StatusBadRequest, "Имя: от 2 до 20 букв или цифр")
		return
	}
	if rude(name) {
		failPin(w, errRude)
		return
	}
	hasPin, err := a.store.HasPin(r.Context(), name)
	switch {
	case errors.Is(err, errNoPlayer) && fakeAdmin(name):
		failPin(w, errFake)
	case errors.Is(err, errNoPlayer):
		reply(w, http.StatusOK, map[string]bool{"exists": false})
	case err != nil:
		internal(w, err)
	case !hasPin:
		failPin(w, errNoPin)
	default:
		reply(w, http.StatusOK, map[string]bool{"exists": true})
	}
}

// names подсказывает имена игроков при вводе.
func (a *API) names(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	if !read(w, r, &in) {
		return
	}
	names := []string{}
	if prefix := strings.TrimLeft(in.Name, " "); prefix != "" && utf8.RuneCountInString(prefix) <= 20 {
		var err error
		if names, err = a.store.Names(r.Context(), prefix); err != nil {
			internal(w, err)
			return
		}
	}
	reply(w, http.StatusOK, map[string][]string{"names": names})
}

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
		Pin  string `json:"pin"`
		Best int    `json:"best"`
	}
	if !read(w, r, &in) {
		return
	}
	name, ok := cleanName(in.Name)
	if !ok {
		fail(w, http.StatusBadRequest, "Имя: от 2 до 20 букв или цифр")
		return
	}
	if rude(name) {
		failPin(w, errRude)
		return
	}
	if fakeAdmin(name) {
		if _, err := a.store.HasPin(r.Context(), name); errors.Is(err, errNoPlayer) {
			failPin(w, errFake)
			return
		}
	}
	if in.Best < 0 || in.Best > maxScore {
		fail(w, http.StatusBadRequest, "Неверный рекорд")
		return
	}
	from := address(r)
	if a.logins.blocked(from) {
		fail(w, http.StatusTooManyRequests, "Слишком много ошибок. Попробуй через 10 минут")
		return
	}
	token, id, err := a.store.Login(r.Context(), name, in.Pin, in.Best)
	if err != nil {
		var locked lockedError
		if errors.Is(err, errBadPin) || errors.As(err, &locked) {
			a.logins.fail(from)
		}
		failPin(w, err)
		return
	}
	player, err := a.store.Player(r.Context(), id)
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"token": token, "player": player})
}

// setPin задаёт или меняет PIN. Доступно только вошедшему устройству.
func (a *API) setPin(w http.ResponseWriter, r *http.Request, id int64) {
	var in struct {
		Pin string `json:"pin"`
	}
	if !read(w, r, &in) {
		return
	}
	token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if err := a.store.SetPin(r.Context(), id, token, in.Pin); err != nil {
		failPin(w, err)
		return
	}
	a.me(w, r, id)
}

func failPin(w http.ResponseWriter, err error) {
	var locked lockedError
	switch {
	case errors.Is(err, errPinShape):
		fail(w, http.StatusBadRequest, "PIN: ровно 4 цифры")
	case errors.Is(err, errWeakPin):
		fail(w, http.StatusBadRequest, "Такой PIN легко угадать, придумай другой")
	case errors.Is(err, errBadPin):
		fail(w, http.StatusForbidden, "PIN не подошёл. Попробуй ещё раз или выбери другое имя")
	case errors.Is(err, errRude):
		fail(w, http.StatusBadRequest, "Плохие слова в имени нельзя. Придумай другое")
	case errors.Is(err, errFake):
		fail(w, http.StatusBadRequest, "Админ в игре уже есть. Придумай другое имя")
	case errors.Is(err, errBanned):
		fail(w, http.StatusForbidden, "Этого игрока забанили за плохое поведение")
	case errors.Is(err, errNoPin):
		fail(w, http.StatusConflict, "Это имя занято. Если оно твоё, открой игру там, где уже играл, и придумай PIN")
	case errors.As(err, &locked):
		minutes := int(math.Ceil(locked.wait.Minutes()))
		fail(w, http.StatusTooManyRequests, fmt.Sprintf("Слишком много ошибок. Подожди %d мин. и попробуй снова", minutes))
	default:
		internal(w, err)
	}
}

func (a *API) me(w http.ResponseWriter, r *http.Request, id int64) {
	player, err := a.store.Player(r.Context(), id)
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"player": player})
}

func (a *API) saveGame(w http.ResponseWriter, r *http.Request, id int64) {
	var g Game
	if !read(w, r, &g) {
		return
	}
	now := time.Now().UnixMilli()
	if !idRe.MatchString(g.ID) || g.Score < 0 || g.Score > maxScore ||
		g.DurationMs < 0 || g.DurationMs > maxDuration ||
		g.Score*minMsPerRow > g.DurationMs+1000 ||
		g.Carrots < 0 || g.Carrots*minMsPerRow > g.DurationMs+1000 {
		fail(w, http.StatusBadRequest, "Неверные данные игры")
		return
	}
	// Игра могла ждать связи с сервером, но не могла пройти в будущем.
	if g.PlayedAt <= 0 || g.PlayedAt > now {
		g.PlayedAt = now
	}
	if err := a.store.SaveGame(r.Context(), id, g); err != nil {
		internal(w, err)
		return
	}
	a.me(w, r, id)
}

// costume выполняет покупку или переодевание и возвращает обновлённого игрока.
func (a *API) costume(do func(context.Context, int64, string) error) func(http.ResponseWriter, *http.Request, int64) {
	return func(w http.ResponseWriter, r *http.Request, id int64) {
		var in struct {
			Costume string `json:"costume"`
		}
		if !read(w, r, &in) {
			return
		}
		switch err := do(r.Context(), id, in.Costume); {
		case errors.Is(err, errNoCostume):
			fail(w, http.StatusBadRequest, "Такого костюма нет")
		case errors.Is(err, errPoor):
			fail(w, http.StatusConflict, "Не хватает морковок")
		case errors.Is(err, errNotOwned):
			fail(w, http.StatusConflict, "Сначала купи этот костюм")
		case err != nil:
			internal(w, err)
		default:
			a.me(w, r, id)
		}
	}
}

func (a *API) color(w http.ResponseWriter, r *http.Request, id int64) {
	var in struct {
		Color string `json:"color"`
	}
	if !read(w, r, &in) {
		return
	}
	if err := a.store.Paint(r.Context(), id, in.Color); errors.Is(err, errColor) {
		fail(w, http.StatusBadRequest, "Неверный цвет")
	} else if err != nil {
		internal(w, err)
	} else {
		a.me(w, r, id)
	}
}

func (a *API) auth(next func(http.ResponseWriter, *http.Request, int64)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		id, err := a.store.PlayerByToken(r.Context(), token)
		if errors.Is(err, errNoPlayer) {
			fail(w, http.StatusUnauthorized, "Нужно ввести имя")
			return
		}
		if err != nil {
			internal(w, err)
			return
		}
		next(w, r, id)
	}
}

func read(w http.ResponseWriter, r *http.Request, into any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(into); err != nil {
		fail(w, http.StatusBadRequest, "Неверный запрос")
		return false
	}
	return true
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		log.Printf("write response: %v", err)
	}
}

func fail(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}

func internal(w http.ResponseWriter, err error) {
	log.Printf("internal error: %v", err)
	fail(w, http.StatusInternalServerError, "Ошибка сервера")
}
