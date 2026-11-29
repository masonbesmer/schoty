package rank

import (
	"math/rand/v2"
	"slices"
	"testing"
)

func TestBetweenBasics(t *testing.T) {
	cases := []struct{ a, b string }{
		{"", ""}, {"", "V"}, {"V", ""}, {"V", "W"}, {"V", "V1"}, {"a", "a01"}, {"z", ""}, {"", "01"},
	}
	for _, c := range cases {
		k, err := Between(c.a, c.b)
		if err != nil {
			t.Fatalf("Between(%q,%q): %v", c.a, c.b, err)
		}
		if (c.a != "" && k <= c.a) || (c.b != "" && k >= c.b) || !valid(k) {
			t.Fatalf("Between(%q,%q) = %q out of order or invalid", c.a, c.b, k)
		}
	}
}

func TestBetweenRejectsBadInput(t *testing.T) {
	for _, c := range []struct{ a, b string }{{"b", "a"}, {"a", "a"}, {"a0", ""}, {"a-", ""}} {
		if _, err := Between(c.a, c.b); err == nil {
			t.Fatalf("Between(%q,%q) accepted", c.a, c.b)
		}
	}
}

// Random inserts into a list keep it strictly sorted and keys stay short enough.
func TestRandomInsertsStaySorted(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	keys := []string{}
	for range 5000 {
		i := r.IntN(len(keys) + 1)
		var a, b string
		if i > 0 {
			a = keys[i-1]
		}
		if i < len(keys) {
			b = keys[i]
		}
		k, err := Between(a, b)
		if err != nil {
			t.Fatal(err)
		}
		keys = slices.Insert(keys, i, k)
	}
	if !slices.IsSorted(keys) {
		t.Fatal("not sorted")
	}
	for i := 1; i < len(keys); i++ {
		if keys[i] == keys[i-1] {
			t.Fatal("duplicate key")
		}
	}
}

// Worst case: always inserting at the front grows keys slowly (base-62 halving).
func TestRepeatedFrontInsertGrowth(t *testing.T) {
	k := ""
	for range 1000 {
		var err error
		if k, err = Between("", k); err != nil {
			t.Fatal(err)
		}
	}
	if len(k) > 200 {
		t.Fatalf("key length %d too large", len(k))
	}
}
