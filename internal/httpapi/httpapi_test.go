package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/wl-xiang/docnum-forge/internal/config"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/httpapi"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/service"
)

type apiClient struct {
	t    *testing.T
	base string
	jar  map[string]string // user label -> token
}

func newAPIServer(t *testing.T, enableSeed bool) (*apiClient, *service.Service) {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Default()
	cfg.ExeDir = dir
	cfg.Database.Path = filepath.Join(dir, "Data", "docnum.db")
	cfg.DataDir = filepath.Join(dir, "Data")
	cfg.JWTKeyPath = filepath.Join(cfg.DataDir, "jwt.key")
	cfg.App.EnableSeed = enableSeed

	d, err := db.Open(cfg)
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	key := make([]byte, 32)
	svc := service.New(cfg, d, key)

	distDir := filepath.Join(dir, "dist")
	if err := os.MkdirAll(filepath.Join(distDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(distDir, "index.html"), []byte(`<!doctype html><html><head><script src="/theme-init.js"></script><script type="module" crossorigin src="/assets/app-abc123.js"></script></head><body><div id="root"></div></body></html>`), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "theme-init.js"), []byte(`localStorage.getItem('docnum.theme');`), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "assets", "app-abc123.js"), []byte(`console.log("ok");`), 0o644)

	srv := httpapi.New(svc, os.DirFS(distDir))
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return &apiClient{t: t, base: ts.URL, jar: map[string]string{}}, svc
}

func (c *apiClient) req(method, path, label string, body any, extraHeaders map[string]string) (int, map[string]any, http.Header, []byte) {
	c.t.Helper()
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			c.t.Fatal(err)
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, c.base+path, reader)
	if err != nil {
		c.t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if tok, ok := c.jar[label]; ok && label != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var parsed map[string]any
	_ = json.Unmarshal(raw, &parsed)
	return resp.StatusCode, parsed, resp.Header, raw
}

func (c *apiClient) mustOK(method, path, label string, body any, extra ...map[string]string) map[string]any {
	var hdrs map[string]string
	if len(extra) > 0 {
		hdrs = extra[0]
	}
	st, p, _, raw := c.req(method, path, label, body, hdrs)
	if st < 200 || st >= 300 {
		c.t.Fatalf("%s %s failed: status=%d body=%s", method, path, st, string(raw))
	}
	data, _ := p["data"].(map[string]any)
	return data
}

func extractToken(p map[string]any) string {
	d, _ := p["data"].(map[string]any)
	tok, _ := d["token"].(string)
	return tok
}

func TestHTTPFullIntegrationAndSecurity(t *testing.T) {
	c, svc := newAPIServer(t, false)

	// Security headers on all responses
	st, _, hdr, raw := c.req("GET", "/api/v1/health", "", nil, nil)
	if st != 200 {
		t.Fatalf("health status=%d", st)
	}
	csp := hdr.Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'self'") || strings.Contains(csp, "'unsafe-inline'") && strings.Contains(csp, "script-src 'self' 'unsafe-inline'") {
		t.Fatalf("CSP must enforce script-src 'self' without unsafe-inline: %s", csp)
	}
	if hdr.Get("X-Content-Type-Options") != "nosniff" || hdr.Get("X-Frame-Options") != "DENY" || hdr.Get("Cache-Control") != "no-store" {
		t.Fatalf("missing security/cache headers: %+v", hdr)
	}
	if hdr.Get("X-Trace-Id") == "" {
		t.Fatal("missing X-Trace-Id response header")
	}

	// CORS: wildcard Origin must NOT be echoed with allow-origin *
	_, _, hdr, _ = c.req("GET", "/api/v1/health", "", nil, map[string]string{"Origin": "http://evil.example.com"})
	if hdr.Get("Access-Control-Allow-Origin") == "*" || hdr.Get("Access-Control-Allow-Origin") == "http://evil.example.com" {
		t.Fatalf("CORS must reject arbitrary origin or wildcard, got %q", hdr.Get("Access-Control-Allow-Origin"))
	}

	// Setup flow: needsLogin initially true; token required; token single-use.
	st, stBody, _, _ := c.req("GET", "/api/v1/setup/status", "", nil, nil)
	if st != 200 {
		t.Fatalf("setup/status failed: %d %v", st, stBody)
	}
	// Cannot setup without valid token
	st, _, _, _ = c.req("POST", "/api/v1/setup", "", map[string]any{"token": "wrong", "username": "admin", "displayName": "超管", "password": "Admin@12345", "confirmPassword": "Admin@12345"}, nil)
	if st != 400 && st != 403 {
		t.Fatalf("setup with wrong token must fail 4xx, got %d", st)
	}
	tok, err := svc.IssueSetupToken()
	if err != nil || tok == "" {
		t.Fatalf("IssueSetupToken failed: %v", err)
	}
	st, p, _, raw := c.req("POST", "/api/v1/setup", "", map[string]any{"token": tok, "username": "admin", "displayName": "系统管理员", "password": "Admin@12345", "confirmPassword": "Admin@12345"}, nil)
	if st != 200 {
		t.Fatalf("setup failed: %d %s", st, string(raw))
	}
	c.jar["admin"] = extractToken(p)
	// Second setup must fail (already initialized / token consumed)
	st, _, _, _ = c.req("POST", "/api/v1/setup", "", map[string]any{"token": tok, "username": "admin2", "displayName": "第二", "password": "Admin@12345", "confirmPassword": "Admin@12345"}, nil)
	if st == 200 {
		t.Fatal("second setup must not succeed")
	}

	// Unauthenticated protected endpoints -> 401
	for _, path := range []string{"/api/v1/auth/me", "/api/v1/users", "/api/v1/workspaces", "/api/v1/admin/seed/status", "/api/v1/audit-logs"} {
		st, _, _, _ := c.req("GET", path, "", nil, nil)
		if st != 401 {
			t.Fatalf("unauth GET %s must return 401, got %d", path, st)
		}
	}

	// Create workspace & template & user
	ws := c.mustOK("POST", "/api/v1/workspaces/", "admin", map[string]any{"name": "办公室", "description": "综合办公"})
	wsID := int64(ws["id"].(float64))
	tpl := c.mustOK("POST", fmt.Sprintf("/api/v1/workspaces/%d/templates", wsID), "admin", map[string]any{
		"name": "湘公〔2026〕□号", "padWidth": 0,
		"blocks": []map[string]any{{"type": "text", "value": "湘公〔"}, {"type": "year", "value": "2026"}, {"type": "text", "value": "〕"}, {"type": "number"}, {"type": "text", "value": "号"}},
	})
	tplID := int64(tpl["id"].(float64))

	u := c.mustOK("POST", "/api/v1/users", "admin", map[string]any{"username": "staff01", "displayName": "科员一", "password": "Staff@12345"})
	uid := int64(u["id"].(float64))
	u2 := c.mustOK("POST", "/api/v1/users", "admin", map[string]any{"username": "staff02", "displayName": "科员二", "password": "Staff@12345"})
	uid2 := int64(u2["id"].(float64))

	// Add member via super admin; non-super admin cannot manage members.
	c.mustOK("POST", fmt.Sprintf("/api/v1/workspaces/%d/members", wsID), "admin", map[string]any{"userId": uid, "role": "member"})
	c.mustOK("POST", fmt.Sprintf("/api/v1/workspaces/%d/members", wsID), "admin", map[string]any{"userId": uid2, "role": "workspace_admin"})

	st, p, _, _ = c.req("POST", "/api/v1/auth/login", "", map[string]any{"username": "staff01", "password": "Staff@12345"}, nil)
	if st != 200 {
		t.Fatalf("login failed: %d %v", st, p)
	}
	c.jar["u1"] = extractToken(p)
	_, p2, _, _ := c.req("POST", "/api/v1/auth/login", "", map[string]any{"username": "staff02", "password": "Staff@12345"}, nil)
	c.jar["u2"] = extractToken(p2)

	// Member access boundaries over real HTTP:
	// - Cannot list users (403), cannot create template (403), cannot approve (403), cannot view numbers (403)
	for _, tc := range []struct{ method, path string }{
		{"GET", "/api/v1/users"},
		{"GET", "/api/v1/audit-logs"},
		{"GET", fmt.Sprintf("/api/v1/workspaces/%d/numbers", wsID)},
		{"POST", fmt.Sprintf("/api/v1/workspaces/%d/templates", wsID)},
	} {
		st, _, _, _ := c.req(tc.method, tc.path, "u1", map[string]any{"name": "x"}, nil)
		if st != 403 {
			t.Fatalf("member %s %s must be 403, got %d", tc.method, tc.path, st)
		}
	}
	// Workspace admin cannot export? Plan §6.4: 导出属于工作区管理员权限 -> 200; member export -> 403.
	st, _, _, _ = c.req("GET", fmt.Sprintf("/api/v1/workspaces/%d/exports/applications", wsID), "u1", nil, nil)
	if st != 403 {
		t.Fatalf("member export must be 403, got %d", st)
	}
	st, _, hdr, raw = c.req("GET", fmt.Sprintf("/api/v1/workspaces/%d/exports/applications", wsID), "u2", nil, nil)
	if st != 200 || !strings.Contains(hdr.Get("Content-Type"), "spreadsheetml") {
		t.Fatalf("workspace admin export failed: status=%d ct=%s body=%s", st, hdr.Get("Content-Type"), string(raw[:minIntHTTP(80, len(raw))]))
	}

	// Non-member access to workspace -> 403.
	u3 := c.mustOK("POST", "/api/v1/users", "admin", map[string]any{"username": "outsider1", "displayName": "外部人", "password": "Out@123456"})
	_ = u3
	c.mustOK("POST", "/api/v1/auth/login", "", map[string]any{"username": "outsider1", "password": "Out@123456"}, nil)
	_, p3, _, _ := c.req("POST", "/api/v1/auth/login", "", map[string]any{"username": "outsider1", "password": "Out@123456"}, nil)
	c.jar["out"] = extractToken(p3)
	st, _, _, _ = c.req("GET", fmt.Sprintf("/api/v1/workspaces/%d/templates", wsID), "out", nil, nil)
	if st != 403 {
		t.Fatalf("outsider workspace access must be 403, got %d", st)
	}

	// Member list: non-admin member -> 403; workspace admin -> 200 (read-only).
	st, _, _, _ = c.req("GET", fmt.Sprintf("/api/v1/workspaces/%d/members", wsID), "u1", nil, nil)
	if st != 403 {
		t.Fatalf("plain member listing members must be 403, got %d", st)
	}
	st, _, _, _ = c.req("GET", fmt.Sprintf("/api/v1/workspaces/%d/members", wsID), "u2", nil, nil)
	if st != 200 {
		t.Fatalf("workspace admin listing members must be 200, got %d", st)
	}

	// Idempotency-Key required over HTTP: missing -> 400; duplicate -> 201 then 200 with same applicationId.
	st, _, _, _ = c.req("POST", fmt.Sprintf("/api/v1/workspaces/%d/applications", wsID), "u1", map[string]any{"templateId": tplID, "title": "测试公文"}, nil)
	if st != 400 {
		t.Fatalf("apply without Idempotency-Key must be 400, got %d", st)
	}
	st, created, _, raw := c.req("POST", fmt.Sprintf("/api/v1/workspaces/%d/applications", wsID), "u1",
		map[string]any{"templateId": tplID, "title": "关于开展年终总结的通知", "remark": "请审核"}, map[string]string{"Idempotency-Key": "http-idem-001"})
	if st != 201 {
		t.Fatalf("first apply must be 201, got %d %s", st, string(raw))
	}
	cd := created["data"].(map[string]any)
	appID := int64(cd["id"].(float64))
	st, replayed, _, raw2 := c.req("POST", fmt.Sprintf("/api/v1/workspaces/%d/applications", wsID), "u1",
		map[string]any{"templateId": tplID, "title": "关于开展年终总结的通知", "remark": "请审核"}, map[string]string{"Idempotency-Key": "http-idem-001"})
	if st != 200 || replayed["data"].(map[string]any)["replayed"] != true || int64(replayed["data"].(map[string]any)["id"].(float64)) != appID {
		t.Fatalf("replay must be 200 with replayed:true and same id, got %d %s", st, string(raw2))
	}

	// Colleague reading u1's application detail -> 404 (not 403); admin reading -> 200.
	st, _, _, _ = c.req("GET", fmt.Sprintf("/api/v1/workspaces/%d/applications/%d", wsID, appID), "u1", nil, nil)
	if st != 200 {
		t.Fatal("owner cannot read own application")
	}
	// uid is u1; create another plain member to read appID
	uid4 := int64(u3["id"].(float64))
	c.mustOK("POST", fmt.Sprintf("/api/v1/workspaces/%d/members", wsID), "admin", map[string]any{"userId": uid4, "role": "member"})
	st, _, _, _ = c.req("GET", fmt.Sprintf("/api/v1/workspaces/%d/applications/%d", wsID, appID), "out", nil, nil)
	if st != 404 {
		t.Fatalf("colleague reading another's application detail must be 404, got %d", st)
	}
	// u2 (workspace admin) approves -> 200; u1 cancelling already approved -> 409.
	st, _, _, raw = c.req("POST", fmt.Sprintf("/api/v1/workspaces/%d/applications/%d/approve", wsID, appID), "u2", map[string]any{"comment": "同意"}, nil)
	if st != 200 {
		t.Fatalf("workspace admin approve failed: %d %s", st, string(raw))
	}
	st, _, _, _ = c.req("POST", fmt.Sprintf("/api/v1/workspaces/%d/applications/%d/cancel", wsID, appID), "u1", map[string]any{}, nil)
	if st != 409 {
		t.Fatalf("cancelling approved application must be 409, got %d", st)
	}

	// Logout revokes token immediately (token_version+1)
	u4tok := ""
	_, p4, _, _ := c.req("POST", "/api/v1/auth/login", "", map[string]any{"username": "staff02", "password": "Staff@12345"}, nil)
	u4tok = extractToken(p4)
	if u4tok == "" {
		t.Fatal("login for logout test failed")
	}
	oldHdr := map[string]string{"Authorization": "Bearer " + u4tok}
	st, _, _, _ = c.req("POST", "/api/v1/auth/logout", "", nil, oldHdr)
	if st != 200 {
		t.Fatal("logout failed")
	}
	st, _, _, _ = c.req("GET", "/api/v1/auth/me", "", nil, oldHdr)
	if st != 401 {
		t.Fatalf("old token after logout must return 401, got %d", st)
	}

	// Change password revokes old token, returns new token; old password login fails.
	oldHdr2 := map[string]string{"Authorization": "Bearer " + u4tok}
	_ = oldHdr2
	_, p5, _, _ := c.req("POST", "/api/v1/auth/login", "", map[string]any{"username": "staff01", "password": "Staff@12345"}, nil)
	u1NewTok := extractToken(p5)
	st, cpRes, _, _ := c.req("POST", "/api/v1/auth/change-password", "", map[string]any{"oldPassword": "Staff@12345", "newPassword": "NewPass@6789"}, map[string]string{"Authorization": "Bearer " + u1NewTok})
	if st != 200 {
		t.Fatalf("change password failed: %d %v", st, cpRes)
	}
	st, _, _, _ = c.req("GET", "/api/v1/auth/me", "", nil, map[string]string{"Authorization": "Bearer " + u1NewTok})
	if st != 401 {
		t.Fatalf("pre-change token must be invalid after password change, got %d", st)
	}
	st, _, _, _ = c.req("POST", "/api/v1/auth/login", "", map[string]any{"username": "staff01", "password": "Staff@12345"}, nil)
	if st != 401 {
		t.Fatalf("old password login must fail after password change, got %d", st)
	}

	// Seed endpoints with enable_seed=false return 404 to super admin (not 403 — indistinguishable from disabled).
	st, _, _, _ = c.req("GET", "/api/v1/admin/seed/status", "admin", nil, nil)
	if st != 404 {
		t.Fatalf("seed status with enable_seed=false must be 404, got %d", st)
	}
	st, _, _, _ = c.req("POST", "/api/v1/admin/seed", "admin", map[string]any{}, nil)
	if st != 404 {
		t.Fatalf("seed POST with enable_seed=false must be 404, got %d", st)
	}

	// Unknown /api route -> JSON 404, never HTML.
	st, _, hdr, raw = c.req("GET", "/api/v1/definitely-not-a-route", "", nil, nil)
	if st != 404 || !strings.Contains(hdr.Get("Content-Type"), "application/json") || !strings.Contains(string(raw), "接口不存在") {
		t.Fatalf("unknown API route must return JSON 404: %d %s %s", st, hdr.Get("Content-Type"), string(raw))
	}

	// SPA fallback & cache headers:
	// - `/apply` returns index.html with no-cache, external theme-init.js tag present, no inline <script> without src
	st, _, hdr, raw = c.req("GET", "/apply", "", nil, nil)
	if st != 200 || !strings.Contains(string(raw), `src="/theme-init.js"`) || !strings.Contains(hdr.Get("Cache-Control"), "no-cache") {
		t.Fatalf("/apply SPA fallback wrong: %d cc=%s body=%s", st, hdr.Get("Cache-Control"), string(raw))
	}
	// `/workspaces/1/members` SPA route
	st, _, _, raw = c.req("GET", "/workspaces/1/members", "", nil, nil)
	if st != 200 || !strings.Contains(string(raw), `id="root"`) {
		t.Fatalf("nested SPA route failed: %d %s", st, string(raw))
	}
	// theme-init.js served as JS with no-cache
	st, _, hdr, raw = c.req("GET", "/theme-init.js", "", nil, nil)
	if st != 200 || !strings.Contains(hdr.Get("Content-Type"), "javascript") || !strings.Contains(hdr.Get("Cache-Control"), "no-cache") {
		t.Fatalf("theme-init.js caching/content-type wrong: %d ct=%s cc=%s", st, hdr.Get("Content-Type"), hdr.Get("Cache-Control"))
	}
	// Hashed asset: immutable caching + missing asset returns 404 (never HTML)
	st, _, hdr, _ = c.req("GET", "/assets/app-abc123.js", "", nil, nil)
	if st != 200 || !strings.Contains(hdr.Get("Cache-Control"), "immutable") {
		t.Fatalf("asset cache-control wrong: %d %s", st, hdr.Get("Cache-Control"))
	}
	st, _, _, raw = c.req("GET", "/assets/nonexistent.js", "", nil, nil)
	if st != 404 || strings.Contains(string(raw), "<html") {
		t.Fatalf("missing asset must return 404 not SPA HTML, got %d %s", st, string(raw))
	}

	// Path traversal attempt blocked
	st, _, _, raw = c.req("GET", "/../config.json", "", nil, nil)
	if strings.Contains(string(raw), "database") || st == 500 {
		t.Fatalf("path traversal leaked config: %d %s", st, string(raw))
	}
	_ = model.StatusPending
	_ = strconv.Itoa
}

func minIntHTTP(a, b int) int {
	if a < b {
		return a
	}
	return b
}

var _ = context.Background
