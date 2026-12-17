package voice

import (
	"regexp"
	"strings"
	"unicode"
)

// Status do resultado de interpretação.
const (
	StatusAccepted    = "accepted"
	StatusNeedsReview = "needs_review"
	StatusDiscarded   = "discarded"
)

// Códigos de motivo de revisão (estáveis, expostos na API).
const (
	ReasonNoSpeech             = "no_speech"
	ReasonAmountMissing        = "amount_missing"
	ReasonAmbiguousTotalOrUnit = "ambiguous_total_or_unit"
	ReasonAlternativeValues    = "alternative_values"
	ReasonMultipleValues       = "multiple_values"
	ReasonApproximateValue     = "approximate_value"
	ReasonUnsupportedFlow      = "unsupported_payment_flow"
	ReasonUnsupportedCommand   = "unsupported_command"
	ReasonNegation             = "negation"
	ReasonInvalidAmount        = "invalid_amount"
	ReasonOutOfRange           = "amount_out_of_range"
)

// ParseResult é o resultado do interpretador (spec §6.1).
type ParseResult struct {
	Status      string
	AmountCents *int64
	Reason      string
}

// Parser interpreta transcrições em português de forma determinística, sem LLM.
// A transcrição é dado não confiável: nunca é executada nem interpolada em SQL.
type Parser struct {
	MaxCents int64
}

func review(reason string) ParseResult { return ParseResult{Status: StatusNeedsReview, Reason: reason} }

func accepted(c int64) ParseResult { return ParseResult{Status: StatusAccepted, AmountCents: &c} }

// maxDigits limita algarismos para evitar overflow de int64.
const maxDigits = 12

// ---------------------------------------------------------------- tokenização

type tokKind int

const (
	tWord tokKind = iota
	tNum
	tPunct
)

type token struct {
	kind tokKind
	text string
	// para tNum
	cents    int64 // valor em centavos (interpretado como reais)
	intVal   int64 // parte inteira
	decimal  bool  // possui casas decimais
	invalid  bool  // formato numérico inválido
	overflow bool
}

var (
	reBracket = regexp.MustCompile(`\[[^\]]*\]|\([^)]*\)|\*[^*]*\*`)
	reCurr    = regexp.MustCompile(`r\s*\$`)
)

var accentMap = map[rune]rune{
	'á': 'a', 'à': 'a', 'â': 'a', 'ã': 'a', 'ä': 'a',
	'é': 'e', 'è': 'e', 'ê': 'e', 'ë': 'e',
	'í': 'i', 'ì': 'i', 'î': 'i', 'ï': 'i',
	'ó': 'o', 'ò': 'o', 'ô': 'o', 'õ': 'o', 'ö': 'o',
	'ú': 'u', 'ù': 'u', 'û': 'u', 'ü': 'u',
	'ç': 'c', 'ñ': 'n',
}

func normalize(s string) string {
	s = reBracket.ReplaceAllString(s, " ")
	s = strings.ToLower(s)
	var b strings.Builder
	for _, r := range s {
		if m, ok := accentMap[r]; ok {
			r = m
		}
		b.WriteRune(r)
	}
	return reCurr.ReplaceAllString(b.String(), " r$ ")
}

func tokenize(s string) []token {
	rs := []rune(normalize(s))
	var toks []token
	for i := 0; i < len(rs); {
		r := rs[i]
		switch {
		case unicode.IsDigit(r):
			j := i
			for j < len(rs) && (unicode.IsDigit(rs[j]) || ((rs[j] == '.' || rs[j] == ',') && j+1 < len(rs) && unicode.IsDigit(rs[j+1]))) {
				j++
			}
			toks = append(toks, parseNumeric(string(rs[i:j])))
			i = j
		case unicode.IsLetter(r):
			j := i
			for j < len(rs) && unicode.IsLetter(rs[j]) {
				j++
			}
			toks = append(toks, token{kind: tWord, text: string(rs[i:j])})
			i = j
		case r == '$':
			// "r$" foi isolado em normalize; "$" sozinho também indica moeda.
			if n := len(toks); n > 0 && toks[n-1].kind == tWord && toks[n-1].text == "r" {
				toks[n-1].text = "r$"
			} else {
				toks = append(toks, token{kind: tWord, text: "r$"})
			}
			i++
		case r == '-' && i+1 < len(rs) && unicode.IsDigit(rs[i+1]):
			toks = append(toks, token{kind: tWord, text: "menos"})
			i++
		case r == '%':
			toks = append(toks, token{kind: tWord, text: "%"})
			i++
		case unicode.IsSpace(r):
			i++
		default:
			toks = append(toks, token{kind: tPunct, text: string(r)})
			i++
		}
	}
	return toks
}

// parseNumeric interpreta algarismos em formato brasileiro (1.500,50) ou com ponto decimal (7.50).
func parseNumeric(raw string) token {
	t := token{kind: tNum, text: raw}
	intPart, frac := raw, ""
	if k := strings.LastIndexByte(raw, ','); k >= 0 {
		intPart, frac = raw[:k], raw[k+1:]
		if strings.Contains(frac, ".") || strings.Contains(intPart, ",") {
			t.invalid = true
			return t
		}
		if !validThousands(intPart) {
			t.invalid = true
			return t
		}
	} else if strings.Contains(raw, ".") {
		parts := strings.Split(raw, ".")
		if validThousands(raw) && len(parts[len(parts)-1]) == 3 {
			intPart = raw
		} else if len(parts) == 2 && len(parts[1]) <= 2 {
			intPart, frac = parts[0], parts[1]
		} else {
			t.invalid = true
			return t
		}
	}
	digits := strings.ReplaceAll(intPart, ".", "")
	digits = strings.TrimLeft(digits, "0")
	if len(digits) > maxDigits {
		t.overflow = true
		return t
	}
	var v int64
	for _, d := range digits {
		v = v*10 + int64(d-'0')
	}
	t.intVal = v
	t.cents = v * 100
	if frac != "" {
		if len(frac) > 2 {
			t.invalid = true
			return t
		}
		if len(frac) == 1 {
			frac += "0"
		}
		t.decimal = true
		t.cents += int64(frac[0]-'0')*10 + int64(frac[1]-'0')
	}
	return t
}

func validThousands(s string) bool {
	if !strings.Contains(s, ".") {
		return true
	}
	parts := strings.Split(s, ".")
	if len(parts[0]) == 0 || len(parts[0]) > 3 {
		return false
	}
	for _, p := range parts[1:] {
		if len(p) != 3 {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------- números por extenso

type wordNum struct {
	val  int64
	slot int // 3 centenas, 2 dezenas, 1 unidades, 0 zero
	teen bool
	cem  bool
}

var numberWords = map[string]wordNum{
	"zero": {0, 0, false, false},
	"um":   {1, 1, false, false}, "uma": {1, 1, false, false},
	"dois": {2, 1, false, false}, "duas": {2, 1, false, false},
	"tres": {3, 1, false, false}, "quatro": {4, 1, false, false}, "cinco": {5, 1, false, false},
	"seis": {6, 1, false, false}, "sete": {7, 1, false, false}, "oito": {8, 1, false, false},
	"nove": {9, 1, false, false},
	"dez":  {10, 2, true, false}, "onze": {11, 2, true, false}, "doze": {12, 2, true, false},
	"treze": {13, 2, true, false}, "quatorze": {14, 2, true, false}, "catorze": {14, 2, true, false},
	"quinze": {15, 2, true, false}, "dezesseis": {16, 2, true, false}, "dezasseis": {16, 2, true, false},
	"dezessete": {17, 2, true, false}, "dezoito": {18, 2, true, false}, "dezenove": {19, 2, true, false},
	"vinte": {20, 2, false, false}, "trinta": {30, 2, false, false}, "quarenta": {40, 2, false, false},
	"cinquenta": {50, 2, false, false}, "cincoenta": {50, 2, false, false}, "sessenta": {60, 2, false, false},
	"setenta": {70, 2, false, false}, "oitenta": {80, 2, false, false}, "noventa": {90, 2, false, false},
	"cem": {100, 3, false, true}, "cento": {100, 3, false, false},
	"duzentos": {200, 3, false, false}, "duzentas": {200, 3, false, false},
	"trezentos": {300, 3, false, false}, "trezentas": {300, 3, false, false},
	"quatrocentos": {400, 3, false, false}, "quatrocentas": {400, 3, false, false},
	"quinhentos": {500, 3, false, false}, "quinhentas": {500, 3, false, false},
	"seiscentos": {600, 3, false, false}, "seiscentas": {600, 3, false, false},
	"setecentos": {700, 3, false, false}, "setecentas": {700, 3, false, false},
	"oitocentos": {800, 3, false, false}, "oitocentas": {800, 3, false, false},
	"novecentos": {900, 3, false, false}, "novecentas": {900, 3, false, false},
}

func isNumberWord(t token) bool {
	if t.kind != tWord {
		return false
	}
	_, ok := numberWords[t.text]
	return ok || t.text == "mil"
}

// parseWordNumber consome a maior expressão numérica por extenso gramaticalmente válida
// a partir de i. "sete e cinquenta" NÃO é composição válida (unidade seguida de dezena),
// então resulta em duas menções, tratadas depois pela regra coloquial.
func parseWordNumber(toks []token, i int) (val int64, end int, ok bool) {
	var total, group int64
	minSlot := 4
	usedMil, any, lastCem, lastZero := false, false, false, false
	j := i
	fits := func(t token) bool {
		if lastZero || lastCem {
			return false
		}
		if t.text == "mil" {
			return !usedMil && any
		}
		w := numberWords[t.text]
		if w.slot == 0 {
			return !any
		}
		return w.slot < minSlot
	}
	apply := func(t token) {
		any = true
		if t.text == "mil" {
			if group == 0 {
				group = 1
			}
			total += group * 1000
			group, minSlot, usedMil = 0, 4, true
			return
		}
		w := numberWords[t.text]
		group += w.val
		lastCem = w.cem
		lastZero = w.slot == 0
		if w.teen {
			minSlot = 1
		} else {
			minSlot = w.slot
		}
	}
	for j < len(toks) {
		t := toks[j]
		if !any {
			if !isNumberWord(t) || t.text == "mil" {
				break
			}
			apply(t)
			j++
			continue
		}
		if t.kind == tWord && t.text == "e" && j+1 < len(toks) && isNumberWord(toks[j+1]) && fits(toks[j+1]) {
			apply(toks[j+1])
			j += 2
			continue
		}
		if isNumberWord(t) && fits(t) {
			// "mil" e números após centenas/dezenas/mil podem vir sem "e" ("dois mil quinhentos", "vinte cinco").
			apply(t)
			j++
			continue
		}
		break
	}
	if !any {
		return 0, i, false
	}
	return total + group, j, true
}

// ---------------------------------------------------------------- menções

type currency int

const (
	curNone currency = iota
	curReais
	curCentavos
)

type mention struct {
	start, end int
	cents      int64
	intVal     int64
	decimal    bool
	invalid    bool
	overflow   bool
	fromWords  bool
	article    bool // "um"/"uma" por extenso, isolado
	cur        currency
	quantity   bool
	measure    bool
}

var (
	reaisWords    = set("reais", "real", "conto", "contos", "pila", "pilas", "reau")
	centavosWords = set("centavos", "centavo", "centavinhos")
	unitWords     = set("litro", "litros", "l", "garrafa", "garrafas", "garrafinha", "garrafinhas",
		"copo", "copos", "copinho", "copinhos", "unidade", "unidades", "coco", "cocos",
		"agua", "aguas", "lata", "latas", "caixa", "caixas", "saco", "sacos", "saquinho", "saquinhos",
		"garrafao", "garrafoes", "pet", "pets")
	measureWords = set("ml", "mls", "mililitro", "mililitros", "hora", "horas", "h", "minuto", "minutos",
		"segundo", "segundos", "dia", "dias", "ano", "anos", "mes", "meses", "semana", "semanas",
		"kg", "quilo", "quilos", "grama", "gramas", "metro", "metros", "vez", "vezes")
	negationWords = set("nao", "nem", "nunca", "jamais")
	commandWords  = set("cancela", "cancelar", "cancele", "cancelei", "apaga", "apagar", "apague",
		"desfaz", "desfazer", "desfaca", "estorna", "estornar", "estorno", "estornei",
		"devolvi", "devolver", "devolucao", "corrige", "corrigir", "corrija")
	flowWords = set("troco", "trocado", "fiado", "fiei", "fiou", "devendo", "deve", "devia", "faltou",
		"falta", "faltando", "metade", "parcela", "parcelas", "parcelado", "desconto", "descontar",
		"desconta", "descontei", "%", "porcento", "gorjeta", "sinal", "adiantado", "emprestado", "emprestei")
	approxWords = set("cerca", "aproximadamente", "quase", "uns", "umas", "tipo", "talvez", "acho")
	negWords    = set("menos", "negativo", "negativa")
	totalWords  = set("total", "todo", "tudo", "totalizando", "totalizou")
	unitPrice   = set("cada", "unitario", "unidade")
	perWords    = set("por", "pelos", "pelas", "pelo", "pela")
)

func set(ws ...string) map[string]bool {
	m := make(map[string]bool, len(ws))
	for _, w := range ws {
		m[w] = true
	}
	return m
}

func isWord(toks []token, i int, words map[string]bool) bool {
	return i >= 0 && i < len(toks) && toks[i].kind == tWord && words[toks[i].text]
}

func extractMentions(toks []token) []mention {
	var ms []mention
	for i := 0; i < len(toks); {
		t := toks[i]
		if t.kind == tNum {
			ms = append(ms, mention{start: i, end: i + 1, cents: t.cents, intVal: t.intVal, decimal: t.decimal, invalid: t.invalid, overflow: t.overflow})
			i++
			continue
		}
		if v, end, ok := parseWordNumber(toks, i); ok {
			m := mention{start: i, end: end, cents: v * 100, intVal: v, fromWords: true}
			if end == i+1 && (t.text == "um" || t.text == "uma") {
				m.article = true
			}
			ms = append(ms, m)
			i = end
			continue
		}
		i++
	}
	// Anotações: moeda prefixada/sufixada, unidade física, medida.
	for k := range ms {
		m := &ms[k]
		if isWord(toks, m.start-1, set("r$")) {
			m.cur = curReais
		}
		switch {
		case isWord(toks, m.end, reaisWords):
			m.cur = curReais
			m.end++
		case isWord(toks, m.end, centavosWords):
			m.cur = curCentavos
			m.end++
		case isWord(toks, m.end, unitWords) && m.cur == curNone:
			m.quantity = true
		case isWord(toks, m.end, measureWords) && m.cur == curNone:
			m.measure = true
		case m.cur == curNone && isWord(toks, m.end, set("por")) && isWord(toks, m.end+1, set("cento")):
			m.measure = true
		}
		if m.quantity || m.measure {
			m.article = false
		}
	}
	return combine(toks, ms)
}

// combine junta "X reais e Y centavos", "X reais e Y" e o coloquial "sete e cinquenta".
func combine(toks []token, ms []mention) []mention {
	var out []mention
	for k := 0; k < len(ms); k++ {
		a := ms[k]
		if k+1 < len(ms) {
			b := ms[k+1]
			joined := b.start == a.end+1 && isWord(toks, a.end, set("e"))
			plain := func(m mention) bool { return !m.quantity && !m.measure && !m.decimal && !m.invalid && !m.overflow }
			if joined && plain(a) && plain(b) {
				var ok bool
				switch {
				case a.cur == curReais && b.cur == curCentavos && b.intVal < 100:
					ok = true
				case a.cur == curReais && b.cur == curNone && b.intVal >= 1 && b.intVal < 100:
					ok = true
				case a.cur == curNone && (b.cur == curNone || b.cur == curReais) && b.intVal >= 10 && b.intVal < 100:
					ok = true
				}
				if ok {
					c := a
					c.end = b.end
					c.cents = a.intVal*100 + b.intVal
					c.decimal = true
					c.article = false
					if a.cur == curNone {
						c.cur = b.cur
					}
					out = append(out, c)
					k++
					continue
				}
			}
		}
		out = append(out, a)
	}
	return out
}

// ---------------------------------------------------------------- decisão

// Parse interpreta a transcrição. Em caso de dúvida, envia à revisão — nunca inventa valor.
func (p Parser) Parse(text string) ParseResult {
	toks := tokenize(text)
	var words []string
	hasContent := false
	for _, t := range toks {
		if t.kind == tWord {
			words = append(words, t.text)
			hasContent = true
		} else if t.kind == tNum {
			hasContent = true
		}
	}
	if !hasContent {
		return review(ReasonNoSpeech)
	}
	has := func(ws map[string]bool) bool {
		for _, w := range words {
			if ws[w] {
				return true
			}
		}
		return false
	}
	phrase := func(a, b string) bool {
		for i := 0; i+1 < len(words); i++ {
			if words[i] == a && words[i+1] == b {
				return true
			}
		}
		return false
	}

	ms := extractMentions(toks)
	var money, qty []mention
	for _, m := range ms {
		switch {
		case m.measure:
		case m.quantity:
			qty = append(qty, m)
		case m.article:
		default:
			money = append(money, m)
		}
	}

	switch {
	case has(negationWords):
		return review(ReasonNegation)
	case has(commandWords):
		return review(ReasonUnsupportedCommand)
	case has(flowWords) || phrase("por", "cento"):
		return review(ReasonUnsupportedFlow)
	case phrase("mais", "ou") || has(approxWords):
		return review(ReasonApproximateValue)
	case has(negWords):
		return review(ReasonInvalidAmount)
	case has(set("ou")) && len(money)+len(qty) >= 2:
		return review(ReasonAlternativeValues)
	}

	if len(money) == 0 {
		return review(ReasonAmountMissing)
	}
	if len(money) > 1 {
		return review(ReasonMultipleValues)
	}
	m := money[0]
	if m.overflow {
		return review(ReasonOutOfRange)
	}
	if m.invalid {
		return review(ReasonInvalidAmount)
	}
	amount := m.cents
	if m.cur == curCentavos {
		if m.decimal {
			return review(ReasonInvalidAmount)
		}
		amount = m.intVal
	}

	hasTotal := has(totalWords) || phrase("ao", "todo")
	hasUnit := has(set("cada")) || phrase("por", "unidade") || phrase("a", "unidade") || has(set("unitario"))
	// "trinta reais por dois litros": valor antes da quantidade, ligado por "por" → total.
	if !hasTotal && len(qty) == 1 && qty[0].start == m.end+1 && isWord(toks, m.end, perWords) {
		hasTotal = true
	}

	var q int64 = 1
	if len(qty) > 1 {
		if !hasTotal || hasUnit {
			return review(ReasonAmbiguousTotalOrUnit)
		}
	} else if len(qty) == 1 {
		if qty[0].decimal || qty[0].invalid || qty[0].overflow || qty[0].intVal <= 0 {
			if !hasTotal || hasUnit {
				return review(ReasonAmbiguousTotalOrUnit)
			}
		} else {
			q = qty[0].intVal
		}
	}

	switch {
	case hasUnit && hasTotal:
		return review(ReasonAmbiguousTotalOrUnit)
	case hasUnit:
		if len(qty) == 0 {
			return review(ReasonAmbiguousTotalOrUnit)
		}
		if q > 0 && amount > 0 && amount > (1<<62)/q {
			return review(ReasonOutOfRange)
		}
		amount *= q
	case q > 1 && !hasTotal:
		return review(ReasonAmbiguousTotalOrUnit)
	}

	if amount <= 0 {
		return review(ReasonInvalidAmount)
	}
	if p.MaxCents > 0 && amount > p.MaxCents {
		return review(ReasonOutOfRange)
	}
	return accepted(amount)
}
