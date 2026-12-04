package tenancy

import (
	"os"
	"strconv"
	"strings"
	"testing"
)

// The contract allows one preference per kind in a PUT; it must follow the kind list.
func TestPreferenceLimitMatchesKinds(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/api-contract/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	spec := string(raw)
	op := strings.Index(spec, "operationId: setNotificationPreferences")
	end := strings.Index(spec[op:], "responses:")
	if op < 0 || end < 0 {
		t.Fatal("setNotificationPreferences not found")
	}
	if want := "maxItems: " + strconv.Itoa(len(NotificationKinds)); !strings.Contains(spec[op:op+end], want) {
		t.Fatalf("request schema lacks %q", want)
	}
	for _, kind := range NotificationKinds {
		if _, ok := notificationDefaults[kind]; !ok {
			t.Errorf("no defaults for %s", kind)
		}
	}
}
