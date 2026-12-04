package httpserver

import (
	"net/netip"
	"testing"
)

func TestClientKeyGroupsIPv6By64(t *testing.T) {
	key := func(s string) string { return clientKey(netip.MustParseAddr(s)) }
	if key("2001:db8::1") != key("2001:db8::ffff:ffff") || key("2001:db8::1") == key("2001:db8:0:1::1") || key("2001:db8::1") != "2001:db8::/64" {
		t.Fatal("IPv6 addresses are not grouped by /64")
	}
	if key("203.0.113.7") != "203.0.113.7" || key("203.0.113.7") == key("203.0.113.8") {
		t.Fatal("IPv4 addresses must stay distinct")
	}
}
