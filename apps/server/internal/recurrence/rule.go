// Package recurrence expands the RFC 5545 subset used by recurring issues (ADR 0035):
// FREQ=DAILY|WEEKLY|MONTHLY, INTERVAL, BYDAY (weekly) and BYMONTHDAY (monthly), anchored
// at a local start date and time of day in an IANA time zone.
package recurrence

import (
	"errors"
	"slices"
	"time"
)

var ErrRule = errors.New("recurrence: invalid rule")

type Freq string

const (
	Daily   Freq = "daily"
	Weekly  Freq = "weekly"
	Monthly Freq = "monthly"
)

// Date is a civil date at midnight UTC; only year, month and day are meaningful.
type Date = time.Time

func Day(y int, m time.Month, d int) Date { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

// Rule is validated by New. ByDay applies to weekly rules, ByMonthDay (1..31, or -1 for the
// last day) to monthly rules. Months without the requested day are skipped (RFC 5545),
// except -1 which always resolves.
type Rule struct {
	Freq         Freq
	Interval     int
	ByDay        []time.Weekday
	ByMonthDay   []int
	Start        Date
	Hour, Minute int
	Location     *time.Location
}

// search bounds keep a pathological rule from looping; New rejects rules with no
// occurrence in that window.
const maxPeriods = 1200

func New(r Rule) (Rule, error) {
	if r.Location == nil || r.Interval < 1 || r.Interval > 365 || r.Hour < 0 || r.Hour > 23 || r.Minute < 0 || r.Minute > 59 {
		return r, ErrRule
	}
	r.Start = Day(r.Start.Year(), r.Start.Month(), r.Start.Day())
	switch r.Freq {
	case Daily:
		if len(r.ByDay) > 0 || len(r.ByMonthDay) > 0 {
			return r, ErrRule
		}
	case Weekly:
		if len(r.ByMonthDay) > 0 || len(r.ByDay) > 7 {
			return r, ErrRule
		}
		if len(r.ByDay) == 0 {
			r.ByDay = []time.Weekday{r.Start.Weekday()}
		}
		r.ByDay = slices.Clone(r.ByDay)
		// Weeks start on Monday (RFC 5545 default WKST=MO).
		slices.SortFunc(r.ByDay, func(a, b time.Weekday) int { return mondayIndex(a) - mondayIndex(b) })
		r.ByDay = slices.Compact(r.ByDay)
	case Monthly:
		if len(r.ByDay) > 0 || len(r.ByMonthDay) > 31 {
			return r, ErrRule
		}
		if len(r.ByMonthDay) == 0 {
			r.ByMonthDay = []int{r.Start.Day()}
		}
		for _, d := range r.ByMonthDay {
			if d == 0 || d < -1 || d > 31 {
				return r, ErrRule
			}
		}
	default:
		return r, ErrRule
	}
	if _, ok := r.next(r.Start); !ok {
		return r, ErrRule
	}
	return r, nil
}

func mondayIndex(d time.Weekday) int { return (int(d) + 6) % 7 }

func days(a, b Date) int { return int(b.Sub(a).Hours() / 24) }

// ceilStep rounds n up to a multiple of step (n may be negative).
func ceilStep(n, step int) int {
	if n <= 0 {
		return 0
	}
	return (n + step - 1) / step * step
}

// next returns the first occurrence date on or after from.
func (r Rule) next(from Date) (Date, bool) {
	if from.Before(r.Start) {
		from = r.Start
	}
	switch r.Freq {
	case Daily:
		return r.Start.AddDate(0, 0, ceilStep(days(r.Start, from), r.Interval)), true
	case Weekly:
		monday := r.Start.AddDate(0, 0, -mondayIndex(r.Start.Weekday()))
		p := ceilStep(days(monday, from)/7-r.Interval+1, r.Interval)
		for range maxPeriods {
			week := monday.AddDate(0, 0, 7*p)
			for _, wd := range r.ByDay {
				d := week.AddDate(0, 0, mondayIndex(wd))
				if !d.Before(from) {
					return d, true
				}
			}
			p += r.Interval
		}
	case Monthly:
		months := (from.Year()-r.Start.Year())*12 + int(from.Month()-r.Start.Month())
		p := ceilStep(months-r.Interval+1, r.Interval)
		for range maxPeriods {
			first := Day(r.Start.Year(), r.Start.Month(), 1).AddDate(0, p, 0)
			last := first.AddDate(0, 1, -1).Day()
			var candidates []Date
			for _, md := range r.ByMonthDay {
				switch {
				case md == -1:
					candidates = append(candidates, first.AddDate(0, 0, last-1))
				case md <= last:
					candidates = append(candidates, first.AddDate(0, 0, md-1))
				}
			}
			slices.SortFunc(candidates, func(a, b Date) int { return a.Compare(b) })
			for _, d := range candidates {
				if !d.Before(from) {
					return d, true
				}
			}
			p += r.Interval
		}
	}
	return Date{}, false
}

// Next returns the first occurrence date on or after from.
func (r Rule) Next(from Date) (Date, bool) { return r.next(Day(from.Year(), from.Month(), from.Day())) }

// At is the instant of an occurrence. A local time inside a DST gap uses the offset
// in force before the gap (RFC 5545 §3.3.5), so 02:30 on a spring-forward day becomes
// 03:30 daylight time. In an overlap the first (earlier) instant is used.
func (r Rule) At(d Date) time.Time {
	t := time.Date(d.Year(), d.Month(), d.Day(), r.Hour, r.Minute, 0, 0, r.Location)
	if t.Hour() == r.Hour && t.Minute() == r.Minute && t.Day() == d.Day() {
		return t
	}
	_, before := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, r.Location).Zone()
	return time.Date(d.Year(), d.Month(), d.Day(), r.Hour, r.Minute, 0, 0, time.FixedZone("", before)).In(r.Location)
}

// Due finds the occurrences from `from` (inclusive) whose instant is at or before now.
// It returns the latest one, the most recent earlier ones it passed over (at most limit,
// oldest first), and the first occurrence after now. ok is false when nothing is due.
func (r Rule) Due(from Date, now time.Time, limit int) (latest Date, skipped []Date, following Date, ok bool) {
	d, found := r.Next(from)
	passed := 0
	for found && !r.At(d).After(now) {
		if ok {
			skipped = append(skipped, latest)
			if len(skipped) > limit {
				skipped = skipped[1:]
			}
			passed++
		}
		latest, ok = d, true
		if passed >= limit {
			// Jump close to now instead of walking a very long gap one day at a time.
			local := now.In(r.Location)
			if jump := Day(local.Year(), local.Month(), local.Day()).AddDate(0, 0, -1); jump.After(d) {
				d = jump
			}
		}
		d, found = r.next(d.AddDate(0, 0, 1))
	}
	return latest, skipped, d, ok
}
