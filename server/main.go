// Сервер игры «Спаси кролика»: вход по имени, рекорды и история игр.
package main

import (
	"context"
	"errors"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// newHandler собирает API и раздачу собранной игры в один сервер.
func newHandler(store *Store, world *World, static string) http.Handler {
	mux := http.NewServeMux()
	(&API{store: store, world: world}).Routes(mux)
	mux.Handle("/", http.FileServer(http.Dir(static)))
	return mux
}

func main() {
	addr := env("ADDR", "127.0.0.1:8080")
	dbPath := env("DB_PATH", filepath.Join("data", "game.db"))
	static := env("STATIC_DIR", filepath.Join("..", "dist"))

	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		log.Fatal(err)
	}
	url := os.Getenv("DATABASE_URL")
	store, err := open(url, dbPath)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer store.Close()

	world := newWorld(rand.Uint64(), func(playerID int64, g Game) error {
		return store.SaveGame(context.Background(), playerID, g)
	})

	// Зимой уровни заканчиваются снежным спуском, как и снег в игре: декабрь, январь, февраль.
	month := time.Now().Month()
	world.road.slopes = month == time.December || month <= time.February

	srv := &http.Server{
		Addr:              addr,
		Handler:           newHandler(store, world, static),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go world.run(ctx.Done())
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		<-ctx.Done()
		// Забеги тех, кто сейчас в общем мире, не должны пропасть.
		world.close()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()

	database := dbPath
	if url != "" {
		database = "PostgreSQL" // адрес не пишем: в нём пароль
	}
	log.Printf("listening on http://%s, database %s", addr, database)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Printf("server stopped: %v", err)
		store.Close()
		os.Exit(1)
	}
	<-stopped
}
