package rules

import (
	"testing"

	"mahjong/internal/core"
)

func TestEvaluateWinHandTypes(t *testing.T) {
	cases := []struct {
		name   string
		spec   string
		melds  []Meld
		want   HandType
		fan    int
		wantOK bool
	}{
		{name: "ping hu basic sequences", spec: "123m 456m 789s 123p 55p", want: HandPingHu, fan: 1, wantOK: true},
		{name: "ping hu any pair as eyes 1s", spec: "123m 456m 789s 234p 11s", want: HandPingHu, fan: 1, wantOK: true},
		{name: "ping hu any pair as eyes honours", spec: "123m 456m 789s 234p EE", want: HandPingHu, fan: 1, wantOK: true},
		{name: "ping hu table driven no extra for hun yi se", spec: "123m 456m 789m 111s 99m", want: HandPingHu, fan: 1, wantOK: true},
		{name: "peng peng hu mixed suits", spec: "111m 222m 333s 444p 55p", want: HandPengPengHu, fan: 2, wantOK: true},
		{name: "peng peng hu with sequence in concealed is not peng peng", spec: "111m 222m 333s 123p 55p", want: HandPingHu, fan: 1, wantOK: true},
		{name: "qing yi se sequences", spec: "123m 234m 456m 678m 99m", want: HandQingYiSe, fan: 2, wantOK: true},
		{name: "xiao qi dui seven distinct pairs", spec: "11m 22m 33s 44s 55p 66p 77p", want: HandXiaoQiDui, fan: 2, wantOK: true},
		{name: "xiao qi dui with honours", spec: "EE SS WW NN CC FF BB", want: HandXiaoQiDui, fan: 2, wantOK: true},
		{name: "da qi dui one quad counts as two pairs", spec: "1111m 22s 33s 44p 55p 66p", want: HandDaQiDui, fan: 4, wantOK: true},
		{name: "da qi dui two quads still four points", spec: "1111m 2222s 33p 44p 55p", want: HandDaQiDui, fan: 4, wantOK: true},
		{name: "da qi dui three quads and a pair", spec: "1111m 2222m 3333m 44m", want: HandDaQiDui, fan: 4, wantOK: true},
		{name: "shi san yao", spec: "119m 19s 19p ESWNCFB", want: HandShiSanYao, fan: 2, wantOK: true},
		{name: "shi san yao pair of honour", spec: "19m 19s 19p EESWNCFB", want: HandShiSanYao, fan: 2, wantOK: true},
		{name: "qing yi se peng peng hu", spec: "111m 222m 333m 444m 55m", want: HandQingYiSePengPengHu, fan: 4, wantOK: true},
		{name: "all honours is only peng peng hu", spec: "EEE SSS WWW NNN CC", want: HandPengPengHu, fan: 2, wantOK: true},
		{name: "da san yuan gets no extra fan", spec: "CCC FFF BBB 123m 99s", want: HandPingHu, fan: 1, wantOK: true},
		{name: "da si xi is still only peng peng hu", spec: "EEE SSS WWW NNN CC", want: HandPengPengHu, fan: 2, wantOK: true},
		{name: "tie qing yi se beats xiao qi dui by display priority", spec: "11223344556677m", want: HandQingYiSe, fan: 2, wantOK: true},
		{name: "kong does not break pure suit or peng peng", spec: "111m 222m 55m", melds: []Meld{meld(MeldAnGang, "3m"), meld(MeldPeng, "4m")}, want: HandQingYiSePengPengHu, fan: 4, wantOK: true},
		{name: "exposed peng keeps pure suit", spec: "123m 456m 789m 99m", melds: []Meld{meld(MeldPeng, "7m")}, want: HandQingYiSe, fan: 2, wantOK: true},
		{name: "mixed meld suit prevents pure suit", spec: "123m 456m 789m 99m", melds: []Meld{meld(MeldPeng, "7s")}, want: HandPingHu, fan: 1, wantOK: true},
		{name: "peng peng with ming gang and bu gang", spec: "111m 55p", melds: []Meld{meld(MeldMingGang, "2s"), meld(MeldPeng, "3p"), meld(MeldBuGang, "4p")}, want: HandPengPengHu, fan: 2, wantOK: true},
		{name: "peng peng with two concealed kongs", spec: "55m", melds: []Meld{meld(MeldAnGang, "1m"), meld(MeldAnGang, "2m"), meld(MeldPeng, "3m"), meld(MeldPeng, "4m")}, want: HandQingYiSePengPengHu, fan: 4, wantOK: true},
		{name: "all triplets needs all triplets not just exposed", spec: "111m 222m 345s 444p 55p", want: HandPingHu, fan: 1, wantOK: true},
		{name: "peng peng hu with honour pair", spec: "111m 222m 333s 444p EE", want: HandPengPengHu, fan: 2, wantOK: true},
		{name: "pure suit with honour meld is not pure", spec: "123m 456m 789m 99m", melds: []Meld{meld(MeldPeng, "E")}, want: HandPingHu, fan: 1, wantOK: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := countsOf(t, tc.spec)
			got, ok := EvaluateWin(c, tc.melds)
			if ok != tc.wantOK {
				t.Fatalf("EvaluateWin ok = %v, want %v (result %+v)", ok, tc.wantOK, got)
			}
			if !ok {
				return
			}
			if got.Type != tc.want || got.Fan != tc.fan {
				t.Fatalf("EvaluateWin = %+v, want type %s fan %d", got, tc.want, tc.fan)
			}
			if got.Name != Info(tc.want).Name {
				t.Fatalf("result name = %q, want %q", got.Name, Info(tc.want).Name)
			}
		})
	}
}

func TestEvaluateWinRejectsInvalidHands(t *testing.T) {
	cases := []struct {
		name  string
		spec  string
		melds []Meld
	}{
		{name: "13 tiles", spec: "123m 456m 789s 123p 5p"},
		{name: "15 tiles", spec: "123m 456m 789s 123p 555p"},
		{name: "not decomposable", spec: "123m 456m 789s 125p 55p"},
		{name: "seven pairs with a meld is not allowed", spec: "11m 22m 33s 44s 55p 66p 77p", melds: []Meld{meld(MeldPeng, "1s")}},
		{name: "thirteen orphans with a meld is not allowed", spec: "119m 19s 19p ESWNCFB", melds: []Meld{meld(MeldPeng, "1s")}},
		{name: "thirteen orphans missing a terminal", spec: "11m 99m 19s 19p ESWNCFBB"},
		{name: "thirteen orphans with extra non-orphan", spec: "119m 19s 19p ESWNCF 2m"},
		{name: "five melds", spec: "55m", melds: []Meld{meld(MeldPeng, "1m"), meld(MeldPeng, "2m"), meld(MeldPeng, "3m"), meld(MeldPeng, "4m"), meld(MeldPeng, "6m")}},
		{name: "invalid meld kind", spec: "123m 456m 789s", melds: []Meld{{Kind: MeldKind(99), Tile: 0, From: -1}}},
		{name: "empty", spec: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got, ok := EvaluateWin(countsOf(t, tc.spec), tc.melds); ok {
				t.Fatalf("expected rejection, got %+v", got)
			}
		})
	}
}

func TestSevenPairsRequiresConcealedAndEven(t *testing.T) {
	// 13 tiles, all paired except one singleton: not a win yet.
	if IsWinningHand(countsOf(t, "11m 22m 33s 44s 55p 66p 7p"), nil) {
		t.Error("13-tile hand must not win")
	}
	// A hand with an odd count and a sequence is not seven pairs.
	if IsWinningHand(countsOf(t, "111m 22m 33s 44s 55p 66p 77p"), nil) {
		t.Error("odd count hand must not be seven pairs")
	}
	// Four of a kind + five pairs is the big seven pairs.
	res, ok := EvaluateWin(countsOf(t, "1111s 22m 33m 44p 55p 66p"), nil)
	if !ok || res.Type != HandDaQiDui || res.Fan != 4 {
		t.Fatalf("big seven pairs = %+v, %v", res, ok)
	}
}

func TestHandTable(t *testing.T) {
	all := AllHandTypes()
	if len(all) != 7 {
		t.Fatalf("hand table has %d entries, want 7", len(all))
	}
	wantFans := map[HandType]int{
		HandPingHu: 1, HandPengPengHu: 2, HandQingYiSe: 2, HandXiaoQiDui: 2,
		HandShiSanYao: 2, HandDaQiDui: 4, HandQingYiSePengPengHu: 4,
	}
	for _, h := range all {
		if wantFans[h.Type] != h.Fan {
			t.Errorf("%s fan = %d, want %d", h.Type, h.Fan, wantFans[h.Type])
		}
	}
	if Info(HandQingYiSePengPengHu).Priority <= Info(HandDaQiDui).Priority {
		t.Error("清一色碰碰胡 must outrank 大七对 on equal fan")
	}
	if !(Info(HandShiSanYao).Priority > Info(HandQingYiSe).Priority &&
		Info(HandQingYiSe).Priority > Info(HandPengPengHu).Priority &&
		Info(HandPengPengHu).Priority > Info(HandXiaoQiDui).Priority) {
		t.Error("2-fan display priority order is wrong")
	}
}

func TestDecomposeTripletFirstDoesNotMissSequenceSolution(t *testing.T) {
	// 111 234 234 234 22: the 1s must be a triplet, and 234s form three
	// sequences; tile-count 14. It should be a standard win (pure).
	c := countsOf(t, "111m 222m 333m 444m 22m")
	_ = c
	// A shape where greedy triplet selection at the lowest tile would fail
	// if backtracking were missing: 1112345678999 + 2? Use a known hand:
	// 111 123 456 789 99 = 11112345678999.
	res, ok := EvaluateWin(countsOf(t, "11112345678999m"), nil)
	if !ok {
		t.Fatal("hand requiring backtracking should win")
	}
	if res.Type != HandQingYiSe {
		t.Fatalf("got %+v, want qing yi se", res)
	}
	// 22233344455566: all triplets/triplets with sequences both possible.
	if res, ok := EvaluateWin(countsOf(t, "22233344455566m"), nil); !ok || res.Type != HandQingYiSePengPengHu {
		t.Fatalf("got %+v ok=%v, want pure peng peng", res, ok)
	}
}

func TestMeldKinds(t *testing.T) {
	for _, k := range []MeldKind{MeldPeng, MeldMingGang, MeldAnGang, MeldBuGang} {
		parsed, err := ParseMeldKind(k.String())
		if err != nil || parsed != k {
			t.Errorf("round trip %v -> %q -> %v, %v", k, k.String(), parsed, err)
		}
	}
	if _, err := ParseMeldKind("chi"); err == nil {
		t.Error("chi is not a valid meld kind")
	}
	if (Meld{Kind: MeldPeng, Tile: core.Tile(0)}).IsKong() {
		t.Error("peng is not a kong")
	}
	for _, k := range []MeldKind{MeldMingGang, MeldAnGang, MeldBuGang} {
		if !(Meld{Kind: k, Tile: core.Tile(0)}).IsKong() {
			t.Errorf("%v should be a kong", k)
		}
	}
	if got := (Meld{Kind: MeldAnGang}).KongPoints(); got != 2 {
		t.Errorf("an gang points = %d, want 2", got)
	}
	if got := (Meld{Kind: MeldBuGang}).KongPoints(); got != 1 {
		t.Errorf("bu gang points = %d, want 1", got)
	}
	if got := (Meld{Kind: MeldMingGang}).KongPoints(); got != 0 {
		t.Errorf("ming gang KongPoints = %d, want 0 (discarder pays directly)", got)
	}
}

func TestOrphans(t *testing.T) {
	orphans := OrphanTiles()
	if len(orphans) != 13 {
		t.Fatalf("orphan count = %d", len(orphans))
	}
	for _, tile := range orphans {
		if !IsOrphan(tile) {
			t.Errorf("%v should be an orphan", tile)
		}
	}
	for _, code := range []string{"2m", "5s", "8p"} {
		if IsOrphan(tileFromCode(code)) {
			t.Errorf("%s must not be an orphan", code)
		}
	}
}
