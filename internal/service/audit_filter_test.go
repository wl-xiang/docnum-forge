package service_test

import (
	"testing"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/service"
)

func TestAuditKeywordEscapesWildcardCharacters(t *testing.T) {
	e := newTestEnv(t, false)
	entries := []map[string]any{
		{"tag": "a_b", "self_review": true, "ratio": "100%", "path": `C:\tmp`},
		{"tag": "aXb", "ratio": "1000", "path": `C:/tmp`},
		{"tag": "plain", "self_review": false},
	}
	for i, d := range entries {
		if err := audit.Write(e.ctx, e.d.Write, audit.Entry{ActorID: &e.admin.ID, Action: audit.AppApprove, Detail: d}); err != nil {
			t.Fatalf("insert audit row %d: %v", i, err)
		}
	}

	cases := []struct {
		kw   string
		want int
	}{
		{"self_review", 2}, // matches literal "self_review" in rows 0 and 2, not underscore-as-wildcard
		{`"self_review":true`, 1},
		{"a_b", 1},       // underscore must match literal '_' only, not 'aXb'
		{"aXb", 1},       // row with aXb must NOT match keyword "a_b"
		{"100%", 1},      // percent must match literal '%' only, not '1000'
		{`C:\\tmp`, 1}, // detail is JSON-encoded text, so one logical '\' is stored as two literal backslashes
	}

	for _, tc := range cases {
		res, ae := e.s.ListAuditLogs(e.ctx, e.admin, service.AuditQuery{Keyword: tc.kw, Page: 1, PageSize: 50})
		if ae != nil {
			t.Fatalf("ListAuditLogs keyword %q failed: %s", tc.kw, ae.Message)
		}
		if int(res.Total) != tc.want || len(res.Items) != tc.want {
			t.Fatalf("keyword %q: expected total=%d, got total=%d items=%d", tc.kw, tc.want, res.Total, len(res.Items))
		}
	}
}
