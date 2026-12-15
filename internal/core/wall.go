package core

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	mrand "math/rand"
)

// Wall is the shuffled 136-tile wall. Tiles are drawn from the front for
// normal turns and from the back for kong replacement draws. The zero value
// is an empty wall.
type Wall struct {
	tiles []Tile
	head  int
	tail  int
}

// NewWallFromTiles builds a wall from an explicit tile sequence. It is used
// by tests that need a deterministic wall. The sequence must contain each of
// the 34 kinds exactly four times.
func NewWallFromTiles(tiles []Tile) (*Wall, error) {
	if len(tiles) != NumTiles {
		return nil, fmt.Errorf("wall must contain %d tiles, got %d", NumTiles, len(tiles))
	}
	counts := Counts(tiles)
	for t, c := range counts {
		if c != CopiesPerKind {
			return nil, fmt.Errorf("tile %s appears %d times, want %d", Tile(t).Code(), c, CopiesPerKind)
		}
	}
	cp := append([]Tile(nil), tiles...)
	return &Wall{tiles: cp, head: 0, tail: len(cp)}, nil
}

// NewShuffledWall creates a wall shuffled with the supplied RNG. If rng is
// nil, a cryptographically seeded RNG is used.
func NewShuffledWall(rng *mrand.Rand) *Wall {
	if rng == nil {
		rng = NewCryptoRand()
	}
	tiles := AllTiles()
	rng.Shuffle(len(tiles), func(i, j int) { tiles[i], tiles[j] = tiles[j], tiles[i] })
	return &Wall{tiles: tiles, head: 0, tail: len(tiles)}
}

// NewCryptoRand returns a math/rand source seeded from crypto/rand. It is
// suitable for shuffling walls and choosing dealers in production.
func NewCryptoRand() *mrand.Rand {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("core: crypto/rand unavailable: " + err.Error())
	}
	seed := int64(binary.LittleEndian.Uint64(b[:]))
	return mrand.New(mrand.NewSource(seed))
}

// Remaining returns how many tiles can still be drawn.
func (w *Wall) Remaining() int {
	if w == nil || w.tail <= w.head {
		return 0
	}
	return w.tail - w.head
}

// DrawFront draws the next normal tile.
func (w *Wall) DrawFront() (Tile, bool) {
	if w == nil || w.head >= w.tail {
		return 0, false
	}
	t := w.tiles[w.head]
	w.head++
	return t, true
}

// DrawBack draws a replacement tile from the end of the wall.
func (w *Wall) DrawBack() (Tile, bool) {
	if w == nil || w.head >= w.tail {
		return 0, false
	}
	w.tail--
	return w.tiles[w.tail], true
}

// RemainingCounts returns the histogram of tiles still inside the wall. It is
// used for invariant checks in simulations and never reveals the order of
// hidden tiles to clients.
func (w *Wall) RemainingCounts() [NumTileKinds]int {
	var c [NumTileKinds]int
	if w == nil {
		return c
	}
	for i := w.head; i < w.tail && i < len(w.tiles); i++ {
		if w.tiles[i].Valid() {
			c[w.tiles[i]]++
		}
	}
	return c
}
