package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Имена игроков, которые могут банить других. Войти под таким именем можно только с его PIN.
//
//go:embed admins.json
var adminsJSON []byte

var admins = func() map[string]bool {
	var names []string
	if err := json.Unmarshal(adminsJSON, &names); err != nil {
		panic(err)
	}
	byKey := map[string]bool{}
	for _, name := range names {
		byKey[strings.ToLower(name)] = true
	}
	return byKey
}()

func isAdmin(name string) bool { return admins[strings.ToLower(name)] }

var (
	errBanned = errors.New("player is banned")
	errRude   = errors.New("rude name")
	errFake   = errors.New("name pretends to be an admin")
)

// Кто может банить. Админ банит всех и назначает заместителей; заместитель банит всех, кроме админа и других заместителей.
const (
	roleAdmin  = "admin"
	roleDeputy = "deputy"
)

// Новое имя со словом «админ» нельзя, чтобы никто не выдавал себя за настоящего.
func fakeAdmin(name string) bool {
	joined := strings.NewReplacer(" ", "", "_", "", "-", "").Replace(strings.ToLower(name))
	return !isAdmin(name) && strings.Contains(lookalikes.Replace(joined), "админ")
}

const bansSchema = `
CREATE TABLE IF NOT EXISTS bans (
	player_id BIGINT PRIMARY KEY REFERENCES players(id),
	banned_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS deputies (
	player_id BIGINT PRIMARY KEY REFERENCES players(id),
	since BIGINT NOT NULL
);
`

func (s *Store) banned(ctx context.Context, id int64) (yes bool, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM bans WHERE player_id = ?)`, id).Scan(&yes)
	return
}

func (s *Store) role(ctx context.Context, id int64, name string) (string, error) {
	if isAdmin(name) {
		return roleAdmin, nil
	}
	var yes bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM deputies WHERE player_id = ?)`, id).Scan(&yes)
	if yes {
		return roleDeputy, err
	}
	return "", err
}

func (s *Store) SetDeputy(ctx context.Context, id int64, on bool) error {
	if !on {
		_, err := s.db.ExecContext(ctx, `DELETE FROM deputies WHERE player_id = ?`, id)
		return err
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO deputies (player_id, since) VALUES (?, ?) ON CONFLICT (player_id) DO NOTHING`, id, time.Now().UnixMilli())
	return err
}

func (s *Store) SetBan(ctx context.Context, id int64, on bool) error {
	if !on {
		_, err := s.db.ExecContext(ctx, `DELETE FROM bans WHERE player_id = ?`, id)
		return err
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO bans (player_id, banned_at) VALUES (?, ?) ON CONFLICT (player_id) DO NOTHING`, id, time.Now().UnixMilli())
	return err
}

// Banned: имена забаненных, сначала последние.
func (s *Store) Banned(ctx context.Context) ([]string, error) {
	return s.names(ctx, `SELECT p.name FROM bans b JOIN players p ON p.id = b.player_id ORDER BY b.banned_at DESC, p.id LIMIT 200`)
}

func (s *Store) Deputies(ctx context.Context) ([]string, error) {
	return s.names(ctx, `SELECT p.name FROM deputies d JOIN players p ON p.id = d.player_id ORDER BY d.since, p.id`)
}

func (s *Store) names(ctx context.Context, query string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names := []string{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}
	return names, rows.Err()
}

// judge возвращает роль того, кто прислал запрос; пустая роль: банить нельзя, ответ уже отправлен.
func (a *API) judge(w http.ResponseWriter, r *http.Request, id int64) string {
	p, err := a.store.Player(r.Context(), id)
	if err != nil {
		internal(w, err)
		return ""
	}
	if p.Role == "" {
		fail(w, http.StatusForbidden, "Банить могут только админ и его заместители")
	}
	return p.Role
}

func (a *API) bans(w http.ResponseWriter, r *http.Request, id int64) {
	if a.judge(w, r, id) != "" {
		a.replyBans(w, r)
	}
}

func (a *API) replyBans(w http.ResponseWriter, r *http.Request) {
	names, err := a.store.Banned(r.Context())
	if err != nil {
		internal(w, err)
		return
	}
	deputies, err := a.store.Deputies(r.Context())
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, http.StatusOK, map[string][]string{"names": names, "deputies": deputies})
}

// target читает запрос вида {name, on} и находит игрока, о котором он. ok=false: ответ уже отправлен.
func (a *API) target(w http.ResponseWriter, r *http.Request) (id int64, role string, on, ok bool) {
	var in struct {
		Name string `json:"name"`
		On   bool   `json:"on"`
	}
	if !read(w, r, &in) {
		return
	}
	name := strings.Join(strings.Fields(in.Name), " ")
	id, err := a.store.playerByName(r.Context(), strings.ToLower(name))
	if errors.Is(err, errNoPlayer) {
		fail(w, http.StatusNotFound, "Нет игрока с таким именем")
		return
	}
	if err == nil {
		role, err = a.store.role(r.Context(), id, name)
	}
	if err != nil {
		internal(w, err)
		return
	}
	return id, role, in.On, true
}

// ban банит или прощает игрока по имени. Забаненный сразу вылетает из игры и голосового чата.
func (a *API) ban(w http.ResponseWriter, r *http.Request, id int64) {
	judge := a.judge(w, r, id)
	if judge == "" {
		return
	}
	target, role, on, ok := a.target(w, r)
	if !ok {
		return
	}
	if on && role == roleAdmin {
		fail(w, http.StatusConflict, "Админа забанить нельзя")
		return
	}
	if on && role == roleDeputy && judge != roleAdmin {
		fail(w, http.StatusConflict, "Заместителя может забанить только админ")
		return
	}
	if on && role == roleDeputy {
		// Забаненный больше не заместитель, даже если его потом простят.
		if err := a.store.SetDeputy(r.Context(), target, false); err != nil {
			internal(w, err)
			return
		}
	}
	if err := a.store.SetBan(r.Context(), target, on); err != nil {
		internal(w, err)
		return
	}
	if on {
		a.world.ban(target)
		a.voices.kick(target)
	}
	a.replyBans(w, r)
}

// autoBan: игра сама банит того, кто ругается в чате. Простить его может админ или заместитель.
func (a *API) autoBan(id int64) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := a.store.SetBan(ctx, id, true); err != nil {
		log.Printf("auto ban: %v", err)
		return
	}
	a.world.ban(id)
	a.voices.kick(id)
}

// deputy: админ назначает заместителя или снимает его.
func (a *API) deputy(w http.ResponseWriter, r *http.Request, id int64) {
	judge := a.judge(w, r, id)
	if judge == "" {
		return
	}
	if judge != roleAdmin {
		fail(w, http.StatusForbidden, "Заместителей назначает только админ")
		return
	}
	target, role, on, ok := a.target(w, r)
	if !ok {
		return
	}
	if role == roleAdmin {
		fail(w, http.StatusConflict, "Это админ, он и так может всё")
		return
	}
	if on {
		banned, err := a.store.banned(r.Context(), target)
		if err != nil {
			internal(w, err)
			return
		}
		if banned {
			fail(w, http.StatusConflict, "Этот игрок забанен, сначала разбань его")
			return
		}
		role = roleDeputy
	} else {
		role = ""
	}
	if err := a.store.SetDeputy(r.Context(), target, on); err != nil {
		internal(w, err)
		return
	}
	a.world.setRole(target, role)
	a.replyBans(w, r)
}

// ---------- Мат в именах ----------

// Похожие латинские буквы и цифры, которыми прячут плохие слова.
var lookalikes = strings.NewReplacer(
	"a", "а", "b", "б", "c", "с", "d", "д", "e", "е", "g", "г", "h", "х", "i", "и", "k", "к", "l", "л", "m", "м",
	"n", "н", "o", "о", "p", "п", "r", "р", "t", "т", "u", "у", "x", "х", "y", "у", "z", "з",
	"0", "о", "3", "з", "4", "ч", "6", "б", "ё", "е", "й", "и")

var (
	rudeRu = regexp.MustCompile(`(^|[^а-я])(на|по|ни|о|до|за|вы|от|а|при)?ху[иеяю]|(^|[^а-я])хер([^а-я]|$)|пизд|пезд|(^|[^а-я])бля|(^|[^а-я])(за|на|вы|до|у|про|отъ|съ|объ|раз|разъ|под|подъ)?[ъь]?еб(а|у|л|и|о|н|$)|долбоеб|муда[кч]|мудил|(^|[^а-я])пид[оаеи]р|г[ао]ндон|шлюх|г[ао]вн|дерьм|ублюд|(^|[^а-я])сук[аиу]([^а-я]|$)|сучк|залуп|дроч|(^|[^а-я])манд[аоу]([^а-я]|$)`)
	rudeEn = regexp.MustCompile(`fuck|shit|bitch|cunt|nigg|whore|faggot|asshole|pussy`)
)

// rude находит мат в имени, в том числе записанный вперемешку латиницей или через пробелы.
func rude(name string) bool {
	low := strings.ToLower(name)
	joined := strings.NewReplacer(" ", "", "_", "", "-", "").Replace(low)
	return rudeEn.MatchString(joined) || rudeRu.MatchString(lookalikes.Replace(low)) || rudeRu.MatchString(lookalikes.Replace(joined))
}
