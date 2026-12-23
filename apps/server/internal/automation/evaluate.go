package automation

import (
	"errors"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"time"

	"schoty/internal/git"
	"schoty/internal/recurrence"

	"github.com/google/uuid"
)

// Issue is the snapshot conditions are evaluated against.
type Issue struct {
	Priority, Status, StatusCategory, Type, Title string
	LabelIDs, AssigneeIDs                         []uuid.UUID
	MilestoneID                                   *uuid.UUID
}

// Evaluate applies a validated condition to an issue.
func Evaluate(c Condition, i Issue) bool {
	switch {
	case c.All != nil:
		for _, x := range c.All {
			if !Evaluate(x, i) {
				return false
			}
		}
		return true
	case c.Any != nil:
		for _, x := range c.Any {
			if Evaluate(x, i) {
				return true
			}
		}
		return false
	case c.Not != nil:
		return !Evaluate(*c.Not, i)
	}
	hasAny := func(ids []uuid.UUID) bool {
		for _, v := range c.Values {
			if id, err := uuid.Parse(v); err == nil && slices.Contains(ids, id) {
				return true
			}
		}
		return false
	}
	switch c.Field + " " + c.Op {
	case "priority in":
		return slices.Contains(c.Values, i.Priority)
	case "status in":
		return slices.Contains(c.Values, i.Status)
	case "statusCategory in":
		return slices.Contains(c.Values, i.StatusCategory)
	case "type in":
		return slices.Contains(c.Values, i.Type)
	case "labels hasAny":
		return hasAny(i.LabelIDs)
	case "labels hasNone":
		return !hasAny(i.LabelIDs)
	case "assignees hasAny":
		return hasAny(i.AssigneeIDs)
	case "assignees hasNone":
		return !hasAny(i.AssigneeIDs)
	case "assignees isEmpty":
		return len(i.AssigneeIDs) == 0
	case "assignees isNotEmpty":
		return len(i.AssigneeIDs) > 0
	case "milestone in":
		return i.MilestoneID != nil && slices.Contains(c.Values, i.MilestoneID.String())
	case "milestone isEmpty":
		return i.MilestoneID == nil
	case "milestone isNotEmpty":
		return i.MilestoneID != nil
	case "title contains":
		return len(c.Values) == 1 && strings.Contains(strings.ToLower(i.Title), strings.ToLower(c.Values[0]))
	}
	return false
}

var weekdays = map[string]time.Weekday{"MO": time.Monday, "TU": time.Tuesday, "WE": time.Wednesday, "TH": time.Thursday,
	"FR": time.Friday, "SA": time.Saturday, "SU": time.Sunday}

// Rule converts a schedule to the recurring-issue rule.
func (r Recurring) Rule() (recurrence.Rule, error) {
	loc, err := time.LoadLocation(r.TimeZone)
	if err != nil || r.TimeZone == "" || strings.EqualFold(r.TimeZone, "local") {
		return recurrence.Rule{}, errors.New("unknown time zone")
	}
	start, err := time.Parse(time.DateOnly, r.StartDate)
	if err != nil {
		return recurrence.Rule{}, errors.New("start date must be YYYY-MM-DD")
	}
	at, err := time.Parse("15:04", r.Time)
	if err != nil {
		return recurrence.Rule{}, errors.New("time must be HH:MM")
	}
	interval := r.Interval
	if interval == 0 {
		interval = 1
	}
	rule := recurrence.Rule{Freq: recurrence.Freq(r.Frequency), Interval: interval, ByMonthDay: r.ByMonthDay, Start: start,
		Hour: at.Hour(), Minute: at.Minute(), Location: loc}
	for _, d := range r.ByDay {
		w, ok := weekdays[d]
		if !ok {
			return recurrence.Rule{}, errors.New("days are MO, TU, WE, TH, FR, SA, SU")
		}
		rule.ByDay = append(rule.ByDay, w)
	}
	return recurrence.New(rule)
}

// ValidWebhookURL accepts https URLs without credentials or fragments, and refuses hosts
// that are literally a loopback name or a non-public address. The address a name resolves
// to is checked when the request is made (SSRF policy of Git hosts).
func ValidWebhookURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2000 || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Fragment != "" {
		return errors.New("the webhook URL must start with https:// and name a host, without a user name, password or fragment")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if addr, err := netip.ParseAddr(host); host == "localhost" || strings.HasSuffix(host, ".localhost") || err == nil && !git.PublicAddr(addr) {
		return errors.New("the webhook URL cannot be a private, loopback or reserved address")
	}
	return nil
}
