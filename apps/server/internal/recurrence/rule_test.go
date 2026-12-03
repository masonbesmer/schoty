package recurrence

import (
	"testing"
	"time"
)

func mustRule(t *testing.T, r Rule) Rule {
	t.Helper()
	out, err := New(r)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func dates(r Rule, from Date, n int) []string {
	var out []string
	for range n {
		d, ok := r.Next(from)
		if !ok {
			break
		}
		out = append(out, d.Format(time.DateOnly))
		from = d.AddDate(0, 0, 1)
	}
	return out
}

func eq(t *testing.T, got, want []string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
}

func TestExpansion(t *testing.T) {
	ny, _ := time.LoadLocation("America/New_York")
	daily := mustRule(t, Rule{Freq: Daily, Interval: 3, Start: Day(2026, 1, 30), Hour: 9, Location: ny})
	eq(t, dates(daily, Day(2026, 1, 1), 3), []string{"2026-01-30", "2026-02-02", "2026-02-05"})
	eq(t, dates(daily, Day(2026, 2, 3), 1), []string{"2026-02-05"})

	// Every second week on Monday and Friday, starting Wednesday 2026-12-02.
	weekly := mustRule(t, Rule{Freq: Weekly, Interval: 2, ByDay: []time.Weekday{time.Friday, time.Monday}, Start: Day(2026, 12, 2), Location: ny})
	eq(t, dates(weekly, Day(2026, 12, 1), 4), []string{"2026-12-04", "2026-12-14", "2026-12-18", "2026-12-28"})
	eq(t, dates(weekly, Day(2026, 12, 8), 1), []string{"2026-12-14"})

	// Day 31 skips short months; -1 is always the last day.
	m31 := mustRule(t, Rule{Freq: Monthly, Interval: 1, ByMonthDay: []int{31}, Start: Day(2026, 1, 31), Location: ny})
	eq(t, dates(m31, Day(2026, 1, 1), 3), []string{"2026-01-31", "2026-03-31", "2026-05-31"})
	last := mustRule(t, Rule{Freq: Monthly, Interval: 1, ByMonthDay: []int{-1, 15}, Start: Day(2028, 1, 20), Location: ny})
	eq(t, dates(last, Day(2028, 1, 1), 4), []string{"2028-01-31", "2028-02-15", "2028-02-29", "2028-03-15"})
	quarterly := mustRule(t, Rule{Freq: Monthly, Interval: 3, Start: Day(2026, 11, 5), Location: ny})
	eq(t, dates(quarterly, Day(2026, 12, 1), 2), []string{"2027-02-05", "2027-05-05"})
}

func TestInvalidRules(t *testing.T) {
	utc := time.UTC
	for name, r := range map[string]Rule{
		"no zone":         {Freq: Daily, Interval: 1, Start: Day(2026, 1, 1)},
		"interval":        {Freq: Daily, Interval: 0, Start: Day(2026, 1, 1), Location: utc},
		"hour":            {Freq: Daily, Interval: 1, Hour: 24, Start: Day(2026, 1, 1), Location: utc},
		"daily byday":     {Freq: Daily, Interval: 1, ByDay: []time.Weekday{time.Monday}, Start: Day(2026, 1, 1), Location: utc},
		"monthday 0":      {Freq: Monthly, Interval: 1, ByMonthDay: []int{0}, Start: Day(2026, 1, 1), Location: utc},
		"never happens":   {Freq: Monthly, Interval: 12, ByMonthDay: []int{30}, Start: Day(2026, 2, 1), Location: utc},
		"unknown freq":    {Freq: "yearly", Interval: 1, Start: Day(2026, 1, 1), Location: utc},
		"weekly monthday": {Freq: Weekly, Interval: 1, ByMonthDay: []int{1}, Start: Day(2026, 1, 1), Location: utc},
	} {
		if _, err := New(r); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestDaylightSaving(t *testing.T) {
	ny, _ := time.LoadLocation("America/New_York")
	r := mustRule(t, Rule{Freq: Daily, Interval: 1, Start: Day(2026, 3, 7), Hour: 2, Minute: 30, Location: ny})
	// Spring forward: 02:30 does not exist on 2026-03-08 and becomes 03:30 EDT.
	if got := r.At(Day(2026, 3, 8)).Format(time.RFC3339); got != "2026-03-08T03:30:00-04:00" {
		t.Fatalf("gap: %s", got)
	}
	if got := r.At(Day(2026, 3, 7)).Format(time.RFC3339); got != "2026-03-07T02:30:00-05:00" {
		t.Fatalf("before gap: %s", got)
	}
	// Fall back: 01:30 happens twice on 2026-11-01; the first instant (EDT) is used.
	r = mustRule(t, Rule{Freq: Daily, Interval: 1, Start: Day(2026, 10, 31), Hour: 1, Minute: 30, Location: ny})
	if got := r.At(Day(2026, 11, 1)).Format(time.RFC3339); got != "2026-11-01T01:30:00-04:00" {
		t.Fatalf("overlap: %s", got)
	}
	// 09:00 local stays 09:00 local across the change: 14:00Z then 13:00Z.
	r = mustRule(t, Rule{Freq: Daily, Interval: 1, Start: Day(2026, 3, 7), Hour: 9, Location: ny})
	if a, b := r.At(Day(2026, 3, 7)).UTC().Hour(), r.At(Day(2026, 3, 9)).UTC().Hour(); a != 14 || b != 13 {
		t.Fatalf("local time not kept: %d %d", a, b)
	}
	// Exactly one occurrence per local day across both transitions.
	seen := map[string]bool{}
	for d := Day(2026, 3, 7); d.Before(Day(2026, 11, 10)); d = d.AddDate(0, 0, 1) {
		n, _ := r.Next(d)
		seen[n.Format(time.DateOnly)] = true
	}
	if len(seen) != 248 {
		t.Fatalf("expected one occurrence per day, got %d", len(seen))
	}
}

func TestDueSkipsMissedOccurrences(t *testing.T) {
	utc := time.UTC
	r := mustRule(t, Rule{Freq: Daily, Interval: 1, Start: Day(2026, 12, 1), Hour: 8, Location: utc})
	now := time.Date(2026, 12, 4, 9, 0, 0, 0, utc)
	latest, skipped, following, ok := r.Due(Day(2026, 12, 1), now, 1000)
	if !ok || latest != Day(2026, 12, 4) || len(skipped) != 3 || skipped[0] != Day(2026, 12, 1) || following != Day(2026, 12, 5) {
		t.Fatalf("got %v %v %v %v", latest, skipped, following, ok)
	}
	if _, _, following, ok := r.Due(Day(2026, 12, 5), now, 1000); ok || following != Day(2026, 12, 5) {
		t.Fatal("nothing should be due before 08:00 tomorrow")
	}
	// Before 08:00 the same day's occurrence is not due yet.
	if latest, _, _, ok := r.Due(Day(2026, 12, 1), time.Date(2026, 12, 4, 7, 0, 0, 0, utc), 1000); !ok || latest != Day(2026, 12, 3) {
		t.Fatalf("got %v", latest)
	}
	// A very long outage stays bounded.
	latest, skipped, following, ok = r.Due(Day(2026, 12, 1), now.AddDate(20, 0, 0), 100)
	if !ok || latest != Day(2046, 12, 4) || len(skipped) > 100 || len(skipped) == 0 || following != Day(2046, 12, 5) {
		t.Fatalf("got %v %d %v", latest, len(skipped), following)
	}
}
