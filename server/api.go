package main

import (
	"encoding/json"
	"errors"
	"log"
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

type API struct{ store *Store }

func (a *API) Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/login", a.login)
	mux.HandleFunc("GET /api/me", a.auth(a.me))
	mux.HandleFunc("POST /api/games", a.auth(a.saveGame))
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

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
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
	if in.Best < 0 || in.Best > maxScore {
		fail(w, http.StatusBadRequest, "Неверный рекорд")
		return
	}
	token, id, err := a.store.Login(r.Context(), name, in.Best)
	if err != nil {
		internal(w, err)
		return
	}
	player, err := a.store.Player(r.Context(), id)
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"token": token, "player": player})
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
