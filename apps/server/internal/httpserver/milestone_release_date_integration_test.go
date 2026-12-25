//go:build integration

package httpserver_test

import (
	"strings"
	"testing"
	"time"
)

// Release notes name the release day in the reader's time zone, so they match the milestone list (ADR 0150, QA
// A17-8); a release name equal to the milestone's name is not repeated in parentheses; an unknown zone is refused.
func TestReleaseNotesDateAndTitle(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "reldate", "RLD", "Release dates")
	m, _ := issueRequest(t, owner, 201, "POST", eng+"/milestones", fieldObject{"name": "3.0.1"}, "", "")
	path := eng + "/milestones/" + m["id"].(string)
	released, _ := issueRequest(t, owner, 200, "POST", path+"/release", fieldObject{"releaseName": "3.0.1"}, `"1"`, "")
	at, err := time.Parse(time.RFC3339Nano, released["releasedAt"].(string))
	if err != nil {
		t.Fatalf("releasedAt: %v", released)
	}
	for _, zone := range []string{"", "Pacific/Kiritimati", "Pacific/Pago_Pago"} {
		query := ""
		loc := time.UTC
		if zone != "" {
			query = "?timeZone=" + zone
			loc, _ = time.LoadLocation(zone)
		}
		notes, _ := issueRequest(t, owner, 200, "GET", path+"/release-notes"+query, nil, "", "")
		md := notes["markdown"].(string)
		want := "# 3.0.1\n\nReleased " + at.In(loc).Format("2006-01-02") + ".\n"
		if !strings.HasPrefix(md, want) {
			t.Fatalf("zone %q: want prefix %q:\n%s", zone, want, md)
		}
	}
	issueRequest(t, owner, 422, "GET", path+"/release-notes?timeZone=Mars/Olympus", nil, "", "")
}
