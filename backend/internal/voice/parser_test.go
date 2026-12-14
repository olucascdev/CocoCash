package voice

import "testing"

func TestParse(t *testing.T) {
	const max = 1_000_000
	tests := []struct {
		name, input, status, reason string
		cents                       int64
	}{
		{"digits", "15", StatusAccepted, "", 1500},
		{"currency", "R$ 15,00", StatusAccepted, "", 1500},
		{"word", "quinze", StatusAccepted, "", 1500},
		{"word currency", "quinze reais", StatusAccepted, "", 1500},
		{"sold", "vendi quinze reais", StatusAccepted, "", 1500},
		{"one liter of", "vendi um litro de 15 reais", StatusAccepted, "", 1500},
		{"one liter for", "vendi um litro por quinze reais", StatusAccepted, "", 1500},
		{"more", "mais cinco reais", StatusAccepted, "", 500},
		{"coconut water", "uma água de coco por dez reais", StatusAccepted, "", 1000},
		{"colloquial", "sete e cinquenta", StatusAccepted, "", 750},
		{"decimal", "R$ 7,50", StatusAccepted, "", 750},
		{"five cents", "sete reais e cinco centavos", StatusAccepted, "", 705},
		{"fifty cents", "sete reais e cinquenta centavos", StatusAccepted, "", 750},
		{"only cents", "cinquenta centavos", StatusAccepted, "", 50},
		{"hundred", "cento e cinquenta reais", StatusAccepted, "", 15000},
		{"explicit total", "dois litros por trinta reais no total", StatusAccepted, "", 3000},
		{"explicit each", "dois litros, quinze reais cada", StatusAccepted, "", 3000},
		{"ambiguous de", "vendi dois litros de quinze reais", StatusNeedsReview, ReasonAmbiguousTotalOrUnit, 0},
		{"missing", "vendi um litro", StatusNeedsReview, ReasonAmountMissing, 0},
		{"alternative", "dez ou quinze reais", StatusNeedsReview, ReasonAlternativeValues, 0},
		{"change", "recebi vinte e dei cinco de troco", StatusNeedsReview, ReasonUnsupportedFlow, 0},
		{"negation", "não vendi quinze reais", StatusNeedsReview, ReasonNegation, 0},
		{"zero", "zero reais", StatusNeedsReview, ReasonInvalidAmount, 0},
		{"negative", "menos cinco reais", StatusNeedsReview, ReasonInvalidAmount, 0},
		{"silence", "", StatusNeedsReview, ReasonNoSpeech, 0},
		{"no value", "vendi coco", StatusNeedsReview, ReasonAmountMissing, 0},
		{"digits and cents", "15 reais e 50 centavos", StatusAccepted, "", 1550},
		{"thousands", "R$ 1.500,00", StatusAccepted, "", 150000},
		{"slang", "quinze conto", StatusAccepted, "", 1500},
		{"price before quantity", "trinta reais por dois litros", StatusAccepted, "", 3000},
		{"blank audio", "[BLANK_AUDIO]", StatusNeedsReview, ReasonNoSpeech, 0},
		{"noise and value", "[noise] quinze reais", StatusAccepted, "", 1500},
		{"multiple values", "quinze reais e vinte reais", StatusNeedsReview, ReasonMultipleValues, 0},
		{"ambiguous por", "dois litros por trinta reais", StatusNeedsReview, ReasonAmbiguousTotalOrUnit, 0},
		{"overflow", "999999999999999999999999 reais", StatusNeedsReview, ReasonOutOfRange, 0},
		{"max", "R$ 10.000,00", StatusAccepted, "", max},
		{"over max", "R$ 10.000,01", StatusNeedsReview, ReasonOutOfRange, 0},
		{"invalid decimal", "R$ 1,234", StatusNeedsReview, ReasonInvalidAmount, 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := (Parser{MaxCents: max}).Parse(tc.input)
			if got.Status != tc.status || got.Reason != tc.reason {
				t.Fatalf("Parse(%q) = %+v, want status %s reason %s", tc.input, got, tc.status, tc.reason)
			}
			if tc.status == StatusAccepted {
				if got.AmountCents == nil || *got.AmountCents != tc.cents {
					t.Fatalf("amount = %v, want %d", got.AmountCents, tc.cents)
				}
			} else if got.AmountCents != nil {
				t.Fatalf("review has amount: %d", *got.AmountCents)
			}
		})
	}
}
