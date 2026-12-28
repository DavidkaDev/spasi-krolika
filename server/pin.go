package main

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	pinIterations = 100_000
	// После стольких ошибок подряд вход по имени закрывается: на минуту, потом на две и так до суток.
	freeAttempts = 5
	maxLock      = 24 * time.Hour
	// Столько ошибок разрешено с одного адреса, чтобы не перебирали имена с одним PIN.
	addressErrors = 20
	addressWindow = 10 * time.Minute
)

var (
	errBadPin   = errors.New("wrong pin")
	errNoPin    = errors.New("account has no pin yet")
	errPinShape = errors.New("pin must be 4 digits")
	errWeakPin  = errors.New("pin is too simple")

	pinRe = regexp.MustCompile(`^[0-9]{4}$`)
)

type lockedError struct{ wait time.Duration }

func (e lockedError) Error() string { return "too many attempts" }

// checkNewPin отклоняет PIN, которые пробуют первыми: 0000, 1234, 9876.
func checkNewPin(pin string) error {
	if !pinRe.MatchString(pin) {
		return errPinShape
	}
	step := int(pin[1]) - int(pin[0])
	if step >= -1 && step <= 1 && int(pin[2])-int(pin[1]) == step && int(pin[3])-int(pin[2]) == step {
		return errWeakPin
	}
	return nil
}

func hashPin(pin string, salt []byte) (string, error) {
	key, err := pbkdf2.Key(sha256.New, pin, salt, pinIterations, 32)
	return hex.EncodeToString(key), err
}

func newPinHash(pin string) (salt, hash string, err error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	hash, err = hashPin(pin, raw)
	return hex.EncodeToString(raw), hash, err
}

func lockFor(fails int) time.Duration {
	if fails < freeAttempts {
		return 0
	}
	return min(maxLock, time.Minute<<min(fails-freeAttempts, 11))
}

// verifyPin проверяет PIN игрока. Попытка засчитывается до проверки, поэтому
// пачка одновременных запросов не даёт лишних попыток.
func (s *Store) verifyPin(ctx context.Context, id int64, pin string) error {
	now := time.Now()
	tx, err := s.db.BeginTx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := tx.lockPlayer(ctx, id); err != nil {
		return err
	}

	var salt, hash string
	var fails int
	var until int64
	if err := tx.QueryRowContext(ctx,
		`SELECT pin_salt, pin_hash, pin_fails, pin_locked_until FROM players WHERE id = ?`, id).
		Scan(&salt, &hash, &fails, &until); err != nil {
		return err
	}
	if hash == "" {
		return errNoPin
	}
	if until > now.UnixMilli() {
		return lockedError{time.Duration(until-now.UnixMilli()) * time.Millisecond}
	}
	fails++
	if _, err := tx.ExecContext(ctx,
		`UPDATE players SET pin_fails = ?, pin_locked_until = ? WHERE id = ?`,
		fails, now.Add(lockFor(fails)).UnixMilli(), id); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}

	raw, err := hex.DecodeString(salt)
	if err != nil {
		return err
	}
	got, err := hashPin(pin, raw)
	if err != nil {
		return err
	}
	if subtle.ConstantTimeCompare([]byte(got), []byte(hash)) != 1 {
		if wait := lockFor(fails); wait > 0 {
			return lockedError{wait}
		}
		return errBadPin
	}
	_, err = s.db.ExecContext(ctx, `UPDATE players SET pin_fails = 0, pin_locked_until = 0 WHERE id = ?`, id)
	return err
}

// SetPin задаёт PIN и выводит из аккаунта все остальные устройства.
func (s *Store) SetPin(ctx context.Context, id int64, token, pin string) error {
	if err := checkNewPin(pin); err != nil {
		return err
	}
	salt, hash, err := newPinHash(pin)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx,
		`UPDATE players SET pin_salt = ?, pin_hash = ?, pin_fails = 0, pin_locked_until = 0 WHERE id = ?`,
		salt, hash, id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM sessions WHERE player_id = ? AND token <> ?`, id, token); err != nil {
		return err
	}
	return tx.Commit()
}

// addColumn дополняет таблицу игроков в базе, созданной раньше.
func (s *Store) addColumn(name, definition string) error {
	var found int
	err := s.db.QueryRow(`SELECT 1 FROM pragma_table_info('players') WHERE name = ?`, name).Scan(&found)
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	_, err = s.db.Exec(`ALTER TABLE players ADD COLUMN ` + name + ` ` + definition)
	return err
}

func (s *Store) migratePin() error {
	for _, c := range [][2]string{
		{"pin_salt", "TEXT NOT NULL DEFAULT ''"},
		{"pin_hash", "TEXT NOT NULL DEFAULT ''"},
		{"pin_fails", "INTEGER NOT NULL DEFAULT 0"},
		{"pin_locked_until", "INTEGER NOT NULL DEFAULT 0"},
	} {
		if err := s.addColumn(c[0], c[1]); err != nil {
			return err
		}
	}
	return nil
}

// limiter считает ошибки входа с одного адреса.
type limiter struct {
	mu    sync.Mutex
	since time.Time
	fails map[string]int
}

func (l *limiter) reset(now time.Time) {
	if l.fails == nil || now.Sub(l.since) > addressWindow {
		l.since, l.fails = now, map[string]int{}
	}
}

func (l *limiter) blocked(address string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.reset(time.Now())
	return address != "" && l.fails[address] >= addressErrors
}

func (l *limiter) fail(address string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.reset(time.Now())
	l.fails[address]++
}

// address: адрес игрока или "", если он неизвестен. Заголовкам верим только от своего
// nginx на этой же машине; nginx дописывает настоящий адрес последним.
func address(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return ""
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return host
	}
	if list := r.Header.Values("X-Forwarded-For"); len(list) > 0 {
		parts := strings.Split(list[len(list)-1], ",")
		return strings.TrimSpace(parts[len(parts)-1])
	}
	return r.Header.Get("X-Real-IP")
}
