package identity

import (
	"strings"
	"testing"
)

func TestValidTimeZone(t *testing.T) {
	for _, zone := range []string{"UTC", "Europe/Berlin", "America/New_York", "America/Argentina/Buenos_Aires", "Asia/Kolkata", "Etc/GMT+5"} {
		if !ValidTimeZone(zone) {
			t.Errorf("%q must be valid", zone)
		}
	}
	for _, zone := range []string{"", "Local", "Mars/Olympus_Mons", "../../etc/passwd", "/etc/localtime", "UTC+3", strings.Repeat("A", 65),
		"posixrules", "Factory", "localtime", "posix/Europe/Berlin", "right/UTC"} {
		if ValidTimeZone(zone) {
			t.Errorf("%q must be refused", zone)
		}
	}
}
