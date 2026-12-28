// Сервер игры «Спаси кролика»: вход по имени, рекорды и история игр.
package main

import (
	"context"
	"errors"
	"log"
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
func newHandler(store *Store, static string) http.Handler {
	mux := http.NewServeMux()
	(&API{store}).Routes(mux)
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
	store, err := openStore(dbPath)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer store.Close()

	srv := &http.Server{
		Addr:              addr,
		Handler:           newHandler(store, static),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()

	log.Printf("listening on http://%s, database %s", addr, dbPath)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Printf("server stopped: %v", err)
		store.Close()
		os.Exit(1)
	}
}
