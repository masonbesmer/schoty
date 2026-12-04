package tenancy

import (
	"math"
	"testing"

	"schoty/internal/api"

	"github.com/google/uuid"
)

func TestValidWidget(t *testing.T) {
	view := uuid.New()
	n := func(v int32) *int32 { return &v }
	group := func(g api.DashboardWidgetGroupBy) *api.DashboardWidgetGroupBy { return &g }
	at := func(w api.DashboardWidget) api.DashboardWidget { w.X, w.Y, w.W, w.H = 0, 0, 4, 2; return w }
	for name, c := range map[string]struct {
		w  api.DashboardWidget
		ok bool
	}{
		"list":               {at(api.DashboardWidget{Kind: api.ViewList, ViewId: &view, Limit: n(50)}), true},
		"list limit 51":      {at(api.DashboardWidget{Kind: api.ViewList, ViewId: &view, Limit: n(51)}), false},
		"list limit 0":       {at(api.DashboardWidget{Kind: api.ViewList, ViewId: &view, Limit: n(0)}), false},
		"list without limit": {at(api.DashboardWidget{Kind: api.ViewList, ViewId: &view}), false},
		"list without view":  {at(api.DashboardWidget{Kind: api.ViewList, Limit: n(5)}), false},
		"list nil view":      {at(api.DashboardWidget{Kind: api.ViewList, ViewId: &uuid.Nil, Limit: n(5)}), false},
		"list with days":     {at(api.DashboardWidget{Kind: api.ViewList, ViewId: &view, Limit: n(5), Days: n(5)}), false},
		"count":              {at(api.DashboardWidget{Kind: api.ViewCount, ViewId: &view}), true},
		"count grouped":      {at(api.DashboardWidget{Kind: api.ViewCount, ViewId: &view, GroupBy: group(api.DashboardWidgetGroupByAssignee)}), true},
		"count bad group":    {at(api.DashboardWidget{Kind: api.ViewCount, ViewId: &view, GroupBy: group("label")}), false},
		"count with limit":   {at(api.DashboardWidget{Kind: api.ViewCount, ViewId: &view, Limit: n(5)}), false},
		"calendar":           {at(api.DashboardWidget{Kind: api.Calendar, ViewId: &view, Days: n(60)}), true},
		"calendar 61 days":   {at(api.DashboardWidget{Kind: api.Calendar, ViewId: &view, Days: n(61)}), false},
		"calendar no days":   {at(api.DashboardWidget{Kind: api.Calendar, ViewId: &view}), false},
		"my work":            {at(api.DashboardWidget{Kind: api.MyWork}), true},
		"my work with view":  {at(api.DashboardWidget{Kind: api.MyWork, ViewId: &view}), false},
		"unknown kind":       {at(api.DashboardWidget{Kind: "chart", ViewId: &view}), false},
		"full width":         {api.DashboardWidget{Kind: api.MyWork, X: 0, Y: 999, W: 12, H: 12}, true},
		"past the last col":  {api.DashboardWidget{Kind: api.MyWork, X: 8, W: 5, H: 1}, false},
		"x overflow":         {api.DashboardWidget{Kind: api.MyWork, X: math.MaxInt32, W: 1, H: 1}, false},
		"negative x":         {api.DashboardWidget{Kind: api.MyWork, X: -1, W: 2, H: 1}, false},
		"zero width":         {api.DashboardWidget{Kind: api.MyWork, W: 0, H: 1}, false},
		"too tall":           {api.DashboardWidget{Kind: api.MyWork, W: 1, H: 13}, false},
		"row 1000":           {api.DashboardWidget{Kind: api.MyWork, Y: 1000, W: 1, H: 1}, false},
		"negative row":       {api.DashboardWidget{Kind: api.MyWork, Y: -1, W: 1, H: 1}, false},
	} {
		if validWidget(c.w) != c.ok {
			t.Errorf("%s: want %v", name, c.ok)
		}
	}
}

func TestWidgetOverlap(t *testing.T) {
	box := func(x, y, w, h int32) api.DashboardWidget { return api.DashboardWidget{X: x, Y: y, W: w, H: h} }
	if !overlaps(box(0, 0, 4, 2), box(3, 1, 2, 2)) || !overlaps(box(0, 0, 12, 1), box(5, 0, 1, 1)) {
		t.Fatal("overlapping widgets not detected")
	}
	if overlaps(box(0, 0, 4, 2), box(4, 0, 4, 2)) || overlaps(box(0, 0, 4, 2), box(0, 2, 4, 2)) {
		t.Fatal("adjacent widgets reported as overlapping")
	}
}
