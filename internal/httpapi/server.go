package httpapi

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"math/rand"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/service"
	"github.com/wl-xiang/docnum-forge/internal/version"
)

const (
	cspPolicy    = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
	maxJSONBody  = 2 << 20
	maxUploadBod = 20 << 20
)

type Server struct {
	svc     *service.Service
	static  fs.FS
	hasDist bool
}

func New(svc *service.Service, static fs.FS) *Server {
	_, err := fs.Stat(static, "index.html")
	return &Server{svc: svc, static: static, hasDist: err == nil}
}

func (s *Server) Handler() http.Handler {
	r := chi.NewRouter()
	r.Use(s.recoverMW, s.accessLogMW, s.securityHeadersMW, s.corsMW)

	r.Route("/api/v1", func(r chi.Router) {
		// Public endpoints
		r.Get("/health", s.handleHealth)
		r.Get("/setup/status", s.handleSetupStatus)
		r.Post("/setup", s.handleSetup)
		r.Post("/auth/login", s.handleLogin)

		// Authenticated endpoints
		r.Group(func(r chi.Router) {
			r.Use(s.authMW)
			r.Post("/auth/logout", s.handleLogout)
			r.Get("/auth/me", s.handleMe)
			r.Post("/auth/change-password", s.handleChangePassword)

			// Super admin: users
			r.Group(func(r chi.Router) {
				r.Use(s.superAdminMW)
				r.Get("/users", s.handleListUsers)
				r.Post("/users", s.handleCreateUser)
				r.Get("/users/import/template", s.handleUserImportTemplate)
				r.Post("/users/import/preview", s.handleUserImportPreview)
				r.Post("/users/import/commit", s.handleUserImportCommit)
				r.Get("/users/import/preview/report", s.handleUserImportPreviewReport)
				r.Get("/users/import/credentials", s.handleUserImportCredentials)

				r.Get("/users/{id}", s.handleGetUser)
				r.Put("/users/{id}", s.handleUpdateUser)
				r.Post("/users/{id}/reset-password", s.handleResetPassword)
				r.Post("/users/{id}/grant-super", s.handleGrantSuper)
				r.Post("/users/{id}/revoke-super", s.handleRevokeSuper)
				r.Delete("/users/{id}", s.handleDeleteUser)

				// Super admin: workspaces lifecycle & member assignment
				r.Get("/audit-logs", s.handleListAudit)
				r.Get("/audit-logs/export", s.handleExportAudit)
				r.Post("/audit-logs/cleanup", s.handleCleanupAudit)
				r.Post("/system/backup", s.handleManualBackup)
				r.Get("/system/backups", s.handleListBackups)

				r.Get("/admin/seed/status", s.handleSeedStatus)
				r.Post("/admin/seed", s.handleSeedGenerate)
				r.Post("/admin/seed/purge", s.handleSeedPurge)
			})

			r.Route("/workspaces", func(r chi.Router) {
				r.Get("/", s.handleListWorkspaces)
				r.Post("/", s.superAdminWrap(s.handleCreateWorkspace))

				// All workspace-scoped routes use wildcard {ws} consistently to avoid chi conflicts.
				r.Route("/{ws}", func(r chi.Router) {
					r.Use(s.workspaceMW)

					r.Get("/", s.handleGetWorkspace)
					r.Put("/", s.superAdminWrap(s.handleUpdateWorkspace))

					r.Get("/members", s.handleListMembers)
					r.Post("/members", s.superAdminWrap(s.handleAddMember))
					r.Put("/members/{uid}", s.superAdminWrap(s.handleUpdateMemberRole))
					r.Delete("/members/{uid}", s.superAdminWrap(s.handleRemoveMember))

					r.Get("/templates", s.handleListTemplates)
					r.Post("/templates", s.adminWrap(s.handleCreateTemplate))
					r.Post("/templates/preview", s.adminWrap(s.handlePreviewTemplate))
					r.Put("/templates/{id}", s.adminWrap(s.handleUpdateTemplate))
					r.Post("/templates/{id}/archive", s.adminWrap(s.handleArchiveTemplate))
					r.Post("/templates/{id}/unarchive", s.adminWrap(s.handleUnarchiveTemplate))
					r.Post("/templates/{id}/clone", s.adminWrap(s.handleCloneTemplate))

					r.Get("/applications", s.handleListApplications)
					r.Post("/applications", s.handleCreateApplication)
					r.Post("/applications/batch-review", s.adminWrap(s.handleBatchReview))
					r.Get("/applications/{id}", s.handleGetApplication)
					r.Put("/applications/{id}", s.handleUpdateApplication)
					r.Post("/applications/{id}/cancel", s.handleCancelApplication)
					r.Post("/applications/{id}/approve", s.adminWrap(s.handleApproveApplication))
					r.Post("/applications/{id}/reject", s.adminWrap(s.handleRejectApplication))
					r.Post("/applications/{id}/void", s.superAdminWrap(s.handleVoidApplication))

					r.Get("/numbers", s.adminWrap(s.handlePoolStats))

					r.Get("/imports/history/template", s.adminWrap(s.handleHistoryTemplate))
					r.Post("/imports/history/preview", s.adminWrap(s.handleHistoryPreview))
					r.Post("/imports/history/commit", s.adminWrap(s.handleHistoryCommit))
					r.Get("/imports/history/preview/report", s.adminWrap(s.handleHistoryPreviewReport))

					r.Get("/exports/applications", s.adminWrap(s.handleExportApplications))
					r.Post("/exports/applications", s.adminWrap(s.handleExportApplicationsPost))
				})
			})
		})

		// Unknown API routes return JSON 404 rather than HTML.
		r.NotFound(func(w http.ResponseWriter, r *http.Request) {
			writeErr(w, model.NotFound("接口不存在"))
		})
		r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"code": 405, "message": "请求方法不支持"})
		})
	})

	r.NotFound(s.serveSPA)
	return r
}

// ---- Middlewares ----

type statusWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (w *statusWriter) WriteHeader(code int) {
	if !w.wroteHeader {
		w.status = code
		w.wroteHeader = true
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(b)
}

func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func newTraceID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err == nil {
		return hex.EncodeToString(b[:])
	}
	return fmt.Sprintf("trc%x", time.Now().UnixNano())
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

func (s *Server) recoverMW(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ww := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("http panic recovered", "trace_id", model.MetaFromContext(r.Context()).TraceID, "panic", rec, "stack", string(debug.Stack()))
				if !ww.wroteHeader {
					writeErr(ww, model.Internal(fmt.Errorf("panic: %v", rec)))
				}
			}
		}()
		next.ServeHTTP(ww, r)
	})
}

func (s *Server) accessLogMW(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		traceID := strings.TrimSpace(r.Header.Get("X-Trace-Id"))
		if traceID == "" || len(traceID) > 64 {
			traceID = newTraceID()
		}
		meta := &model.RequestMeta{TraceID: traceID, IP: clientIP(r)}
		ctx := model.WithMeta(r.Context(), meta)
		ww := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		ww.Header().Set("X-Trace-Id", traceID)
		next.ServeHTTP(ww, r.WithContext(ctx))
		dur := time.Since(start)
		if strings.HasSuffix(r.URL.Path, "/health") {
			slog.Debug("http request", "method", r.Method, "path", r.URL.Path, "status", ww.status, "duration_ms", dur.Milliseconds(), "trace_id", traceID)
			return
		}
		uidVal := meta.UserID
		if u := model.UserFromContext(ctx); u != nil {
			uidVal = u.ID
		}
		wsVal := meta.WorkspaceID
		if acc := model.WorkspaceAccessFromContext(ctx); acc != nil {
			wsVal = acc.Workspace.ID
		}
		slog.Info("http request", "method", r.Method, "path", r.URL.Path, "status", ww.status,
			"duration_ms", dur.Milliseconds(), "trace_id", traceID, "user_id", uidVal, "workspace_id", wsVal)
	})
}

func (s *Server) securityHeadersMW(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", cspPolicy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) corsMW(next http.Handler) http.Handler {
	allowed := map[string]bool{}
	for _, o := range s.svc.Cfg.Server.CORSOrigins {
		if o != "" {
			allowed[strings.TrimRight(o, "/")] = true
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			u, err := url.Parse(origin)
			if err == nil && (u.Host == r.Host || allowed[strings.TrimRight(origin, "/")]) {
				// Same-origin or explicitly configured intranet origin only; never wildcard '*'.
				h := w.Header()
				h.Set("Access-Control-Allow-Origin", origin)
				h.Set("Vary", "Origin")
				h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key")
				h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
				h.Set("Access-Control-Max-Age", "600")
			}
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) authMW(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := strings.TrimSpace(r.Header.Get("Authorization"))
		if h == "" || len(h) < 8 || !strings.EqualFold(h[:6], "Bearer") {
			writeErr(w, model.Unauthorized("请先登录"))
			return
		}
		token := strings.TrimSpace(h[6:])
		u, ae := s.svc.AuthenticateToken(r.Context(), token)
		if ae != nil {
			writeErr(w, ae)
			return
		}
		ctx := model.WithUser(r.Context(), u)
		meta := model.MetaFromContext(ctx)
		meta.UserID = u.ID
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Server) superAdminMW(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := model.UserFromContext(r.Context())
		if u == nil {
			writeErr(w, model.Unauthorized("请先登录"))
			return
		}
		if !u.IsSuperAdmin {
			writeErr(w, model.Forbidden("仅超级管理员可执行此操作"))
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) workspaceMW(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw := chi.URLParam(r, "ws")
		wsID, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || wsID <= 0 {
			writeErr(w, model.BadRequest("工作区 ID 无效"))
			return
		}
		u := model.UserFromContext(r.Context())
		access, ae := s.svc.ResolveWorkspaceAccess(r.Context(), u, wsID)
		if ae != nil {
			writeErr(w, ae)
			return
		}
		meta := model.MetaFromContext(r.Context())
		meta.WorkspaceID = wsID
		next.ServeHTTP(w, r.WithContext(model.WithWorkspaceAccess(r.Context(), access)))
	})
}

func (s *Server) adminWrap(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		access := model.WorkspaceAccessFromContext(r.Context())
		if access == nil || !access.IsAdmin {
			writeErr(w, model.Forbidden("仅工作区管理员可执行此操作"))
			return
		}
		h(w, r)
	}
}

func (s *Server) superAdminWrap(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := model.UserFromContext(r.Context())
		if u == nil || !u.IsSuperAdmin {
			writeErr(w, model.Forbidden("仅超级管理员可执行此操作"))
			return
		}
		h(w, r)
	}
}

func (s *Server) user(r *http.Request) *model.User {
	return model.UserFromContext(r.Context())
}

func (s *Server) access(r *http.Request) *model.WorkspaceAccess {
	return model.WorkspaceAccessFromContext(r.Context())
}

// ---- Response & Parsing Helpers ----

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeOK(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusOK, map[string]any{"code": 0, "message": "ok", "data": data})
}

func writeCreated(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusCreated, map[string]any{"code": 0, "message": "ok", "data": data})
}

func writeErr(w http.ResponseWriter, ae *model.AppError) {
	if ae == nil {
		return
	}
	code := ae.Code
	if code == 0 {
		code = ae.Status
	}
	if ae.Status >= 500 {
		slog.Error("internal server error", "err", ae.Cause, "msg", ae.Message)
	}
	writeJSON(w, ae.Status, map[string]any{"code": code, "message": ae.Message})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) *model.AppError {
	wrapped := http.MaxBytesReader(w, r.Body, maxJSONBody)
	defer wrapped.Close()
	body, err := io.ReadAll(wrapped)
	if err != nil {
		return model.BadRequest("请求体过大或读取失败")
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return nil
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return model.BadRequest("请求 JSON 格式不正确：" + friendlyJSONErr(err))
	}
	return nil
}

func friendlyJSONErr(err error) string {
	var ute *json.UnmarshalTypeError
	if errors.As(err, &ute) {
		return fmt.Sprintf("字段 %s 类型不正确", ute.Field)
	}
	return "请检查字段格式"
}

func intParam(r *http.Request, key string, def int) int {
	v := strings.TrimSpace(r.URL.Query().Get(key))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

func int64Param(r *http.Request, key string) int64 {
	n, _ := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get(key)), 10, 64)
	return n
}

func pageParams(r *http.Request) (int, int) {
	page := intParam(r, "page", 1)
	ps := intParam(r, "page_size", 0)
	if ps == 0 {
		ps = intParam(r, "pageSize", 20)
	}
	if page < 1 {
		page = 1
	}
	if ps < 1 {
		ps = 20
	}
	if ps > 100 {
		ps = 100
	}
	return page, ps
}

func pathID(r *http.Request, key string) (int64, *model.AppError) {
	v := chi.URLParam(r, key)
	id, err := strconv.ParseInt(v, 10, 64)
	if err != nil || id <= 0 {
		return 0, model.BadRequest("资源 ID 参数无效")
	}
	return id, nil
}

func queryValues(r *http.Request, keys ...string) []string {
	var out []string
	q := r.URL.Query()
	for _, k := range keys {
		for _, raw := range q[k] {
			for _, part := range strings.Split(raw, ",") {
				part = strings.TrimSpace(part)
				if part != "" {
					out = append(out, part)
				}
			}
		}
	}
	return out
}

func parseInt64List(vals []string) []int64 {
	var out []int64
	for _, s := range vals {
		n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
		if err == nil && n > 0 {
			out = append(out, n)
		}
	}
	return out
}

func parseBoolish(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "1", "true", "yes":
		return "1"
	case "0", "false", "no":
		return "0"
	}
	return ""
}

func appListQueryFromRequest(r *http.Request) service.AppListQuery {
	page, ps := pageParams(r)
	var applicantID *int64
	if id := int64Param(r, "applicantId"); id > 0 {
		applicantID = &id
	}
	q := service.AppListQuery{
		TemplateID:  int64Param(r, "templateId"),
		TemplateIDs: parseInt64List(queryValues(r, "templateIds")),
		Status:      r.URL.Query().Get("status"),
		Statuses:    queryValues(r, "statuses"),
		ApplicantID: applicantID,
		ApplicantKw: firstNonEmpty(r.URL.Query().Get("applicantKw"), r.URL.Query().Get("applicant")),
		Keyword:     r.URL.Query().Get("keyword"),
		From:        r.URL.Query().Get("from"),
		To:          r.URL.Query().Get("to"),
		IsImported:  parseBoolish(r.URL.Query().Get("isImported")),
		Page:        page,
		PageSize:    ps,
	}
	return q
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func (s *Server) serveXLSX(w http.ResponseWriter, r *http.Request, data []byte, filename string) {
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="export.xlsx"; filename*=UTF-8''%s`, url.PathEscape(filename)))
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) serveXLSXPath(w http.ResponseWriter, r *http.Request, fullPath, downloadName string, rows int64) {
	data, err := os.ReadFile(fullPath)
	if err != nil {
		writeErr(w, model.Internal(err))
		return
	}
	if rows >= 0 {
		w.Header().Set("X-Export-Rows", strconv.FormatInt(rows, 10))
	}
	w.Header().Set("X-Export-File-Name", url.PathEscape(downloadName))
	s.serveXLSX(w, r, data, downloadName)
}

// openUpload returns a reader for the uploaded xlsx file (multipart 'file' field or raw body).
// Caller must close returned closer.
func (s *Server) openUpload(w http.ResponseWriter, r *http.Request) (io.Reader, func(), *model.AppError) {
	ct := r.Header.Get("Content-Type")
	cleanup := func() {}
	if strings.Contains(strings.ToLower(ct), "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, maxUploadBod)
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			return nil, cleanup, model.BadRequest("上传文件过大（上限 20MB）或表单格式错误")
		}
		cleanup = func() {
			if r.MultipartForm != nil {
				_ = r.MultipartForm.RemoveAll()
			}
		}
		f, fh, err := r.FormFile("file")
		if err != nil {
			f, fh, err = r.FormFile("upload")
		}
		if err != nil {
			return nil, cleanup, model.BadRequest("请选择要上传的 .xlsx 文件（表单字段名 file）")
		}
		filename := fh.Filename
		if strings.ToLower(filepath.Ext(filename)) != ".xlsx" {
			_ = f.Close()
			return nil, cleanup, model.BadRequest("仅支持 .xlsx 格式文件，请勿上传 .xls 或改名文件")
		}
		// Enforce declared size limit too.
		if fh.Size > maxUploadBod {
			_ = f.Close()
			return nil, cleanup, model.BadRequest("上传文件不能超过 20MB")
		}
		return f, func() { _ = f.Close(); cleanup() }, nil
	}
	// Raw xlsx body fallback.
	wrapped := http.MaxBytesReader(w, r.Body, maxUploadBod)
	return wrapped, func() { _ = wrapped.Close() }, nil
}

func formOrJSONBool(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "true", "1", "yes", "on":
		return true
	}
	return false
}

// ---- Static SPA Serving ----

func mimeByExt(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	case ".json":
		return "application/json; charset=utf-8"
	case ".txt":
		return "text/plain; charset=utf-8"
	}
	return "application/octet-stream"
}

func (s *Server) writeEmbeddedFile(w http.ResponseWriter, r *http.Request, name string, noCache bool) bool {
	if !s.hasDist {
		return false
	}
	data, err := fs.ReadFile(s.static, name)
	if err != nil {
		return false
	}
	w.Header().Set("Content-Type", mimeByExt(name))
	if noCache {
		w.Header().Set("Cache-Control", "no-cache, must-revalidate")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeContent(w, r, path.Base(name), time.Time{}, bytes.NewReader(data))
	return true
}

func (s *Server) serveSPA(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	if strings.HasPrefix(p, "/api/") {
		writeErr(w, model.NotFound("接口不存在"))
		return
	}
	if p == "/theme-init.js" {
		if s.writeEmbeddedFile(w, r, "theme-init.js", true) {
			return
		}
	}
	clean := strings.TrimPrefix(path.Clean("/"+p), "/")
	if clean != "" && clean != "." {
		if strings.HasPrefix(clean, "assets/") {
			if s.writeEmbeddedFile(w, r, clean, false) {
				return
			}
			// Missing hashed asset should 404 rather than return HTML (prevents MIME confusion).
			http.NotFound(w, r)
			return
		}
		if strings.Contains(path.Base(clean), ".") && clean != "index.html" {
			if s.writeEmbeddedFile(w, r, clean, true) {
				return
			}
		}
	}
	if s.writeEmbeddedFile(w, r, "index.html", true) {
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusServiceUnavailable)
	_, _ = io.WriteString(w, "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>前端资源未构建</title><body style=\"font-family:sans-serif;padding:40px\"><h2>前端静态资源尚未构建</h2><p>请先在项目根目录执行 <code>make web &amp;&amp; make build</code> 后重启服务。</p></body></html>")
}

// handleHealth returns DB readability and cached pool consistency report.
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	var dbOK = true
	err := s.svc.DB.Read.QueryRowContext(r.Context(), "SELECT 1").Scan(new(int))
	if err != nil {
		dbOK = false
	}
	rep := s.svc.ConsistencyReport()
	consOK := rep == nil || rep.OK || rep.Skipped
	payload := map[string]any{
		"status":        "ok",
		"dbOk":          dbOK,
		"consistencyOk": consOK,
		"version":       version.Version,
		"time":          time.Now().UTC().Format(time.RFC3339),
	}
	if rep != nil {
		payload["consistency"] = rep
	}
	if !dbOK || !consOK {
		payload["status"] = "unhealthy"
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"code": 503, "message": "服务自检未通过", "data": payload})
		return
	}
	writeOK(w, payload)
}
