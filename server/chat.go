package main

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Общий чат мира. Сообщения живут только в памяти: новым игрокам видны последние.

const (
	maxChatRunes = 80
	chatKeep     = 20
	chatAge      = 900.0
	// Подряд можно написать chatBurst сообщений, дальше одно в 2 секунды.
	chatRate  = 0.5
	chatBurst = 4.0
	// За первый мат предупреждаем, за сообщение с матом номер swearLimit баним.
	swearLimit = 2
)

type chatLine struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Role string `json:"role,omitempty"`
	Text string `json:"text"`

	playerID int64
	at       float64
}

type chatMsg struct {
	K     string     `json:"k"`
	Lines []chatLine `json:"lines"`
}

// unchatMsg убирает с экрана сообщения забаненного.
type unchatMsg struct {
	K   string `json:"k"`
	IDs []int  `json:"ids"`
}

// chat рассылает сообщение всем. true: игрок снова ругается матом, его пора забанить.
func (w *World) chat(r *runner, text string) bool {
	text, swore := cleanChat(text)
	if text == "" {
		return false
	}
	// Админа и заместителей игра сама не банит, это решает админ.
	if swore && r.role == "" {
		if w.swears == nil {
			w.swears = map[int64]int{}
		}
		w.swears[r.playerID]++
		if w.swears[r.playerID] >= swearLimit {
			// После прощения снова сначала предупреждение.
			delete(w.swears, r.playerID)
			return true
		}
		r.conn.send(noHelpMsg{"slow", "Не ругайся! За следующее плохое слово будет бан"})
	}
	r.chatAllowance = min(chatBurst, r.chatAllowance+(w.now-r.chatAt)*chatRate)
	if r.chatAt == 0 {
		r.chatAllowance = chatBurst
	}
	r.chatAt = w.now
	if r.chatAllowance < 1 {
		r.conn.send(noHelpMsg{"slow", "Подожди немного и напиши снова"})
		return false
	}
	r.chatAllowance--
	w.chatID++
	line := chatLine{ID: w.chatID, Name: r.name, Role: r.role, Text: text, playerID: r.playerID, at: w.now}
	w.chatLog = append(w.chatLog, line)
	if len(w.chatLog) > chatKeep {
		w.chatLog = w.chatLog[1:]
	}
	w.everyone(chatMsg{"chat", []chatLine{line}})
	return false
}

// setRole: игрока назначили заместителем или сняли, пока он в игре.
func (w *World) setRole(playerID int64, role string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if r := w.runners[playerID]; r != nil {
		r.role = role
	}
}

func (w *World) everyone(msg any) {
	for _, r := range w.runners {
		if r.conn != nil {
			r.conn.send(msg)
		}
	}
}

// sendChat показывает вошедшему, о чём говорили только что.
func (w *World) sendChat(conn peer) {
	lines := []chatLine{}
	for _, l := range w.chatLog {
		if w.now-l.at < chatAge {
			lines = append(lines, l)
		}
	}
	if len(lines) > 0 {
		conn.send(chatMsg{"chat", lines})
	}
}

func (w *World) unchat(playerID int64) {
	keep, ids := []chatLine{}, []int{}
	for _, l := range w.chatLog {
		if l.playerID == playerID {
			ids = append(ids, l.ID)
		} else {
			keep = append(keep, l)
		}
	}
	w.chatLog = keep
	if len(ids) > 0 {
		w.everyone(unchatMsg{"unchat", ids})
	}
}

// В игру играют дети: ссылки и телефоны в чате тоже скрываем.
var private = regexp.MustCompile(`(?i)(https?://|www\.)\S+|\S+\.(ru|com|kz|net|org|me)(/\S*)?($|\s)|\+?\d([\s()-]*\d){6,}`)

// cleanChat убирает лишнее и закрывает звёздочками мат, ссылки и телефоны. swore: в сообщении был мат.
func cleanChat(raw string) (clean string, swore bool) {
	raw = strings.Map(func(c rune) rune {
		if unicode.IsSpace(c) {
			return ' '
		}
		if !unicode.IsPrint(c) || unicode.Is(unicode.Mn, c) {
			return -1
		}
		return c
	}, raw)
	words := strings.Fields(raw)
	text := strings.Join(words, " ")
	if utf8.RuneCountInString(text) > maxChatRunes {
		text = string([]rune(text)[:maxChatRunes])
	}
	text = strings.TrimSpace(private.ReplaceAllString(text, "*** "))
	words = strings.Fields(text)
	out := []string{}
	for i := 0; i < len(words); i++ {
		// Слово по буквам через пробел проверяем целиком.
		end := i
		for end < len(words) && utf8.RuneCountInString(words[end]) == 1 {
			end++
		}
		if end-i >= 3 && rude(strings.Join(words[i:end], "")) {
			out, swore = append(out, "***"), true
			i = end - 1
			continue
		}
		if rude(words[i]) {
			out, swore = append(out, "***"), true
			continue
		}
		out = append(out, words[i])
	}
	return strings.Join(out, " "), swore
}
