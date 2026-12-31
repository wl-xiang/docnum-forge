package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
	"github.com/wl-xiang/docnum-forge/internal/service"
)

// ---- Auth & Setup ----

func (s *Server) handleSetupStatus(w http.ResponseWriter, r *http.Request) {
	writeOK(w, s.svc.SetupInfo())
}

func (s *Server) handleSetup(w http.ResponseWriter, r *http.Request) {
	var in service.SetupInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	if in.Token == "" {
		// Allow token via query param (e.g. form fallback).
		in.Token = r.URL.Query().Get("token")
	}
	res, ae := s.svc.Setup(r.Context(), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.Login(r.Context(), in.Username, in.Password, clientIP(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if ae := s.svc.Logout(r.Context()); ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]bool{"ok": true})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	me, ae := s.svc.Me(r.Context(), s.user(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, me)
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	var in service.ChangePasswordInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.ChangePassword(r.Context(), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

// ---- Users (Super Admin) ----

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	page, ps := pageParams(r)
	f := repo.UserFilter{
		Keyword: r.URL.Query().Get("keyword"),
		Status:  firstNonEmpty(r.URL.Query().Get("status"), "all"),
		Page:    page, PageSize: ps,
	}
	switch r.URL.Query().Get("isSuperAdmin") {
	case "true", "1":
		b := true
		f.IsSuperAdmin = &b
	case "false", "0":
		b := false
		f.IsSuperAdmin = &b
	}
	res, ae := s.svc.ListUsers(r.Context(), s.user(r), f)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleCreateUser(w http.ResponseWriter, r *http.Request) {
	var in service.CreateUserInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	u, ae := s.svc.CreateUser(r.Context(), s.user(r), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeCreated(w, u)
}

func (s *Server) handleGetUser(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	u, err := repo.GetUserByID(r.Context(), s.svc.DB.Read, id)
	if err != nil {
		writeErr(w, model.Internal(err))
		return
	}
	if u == nil {
		writeErr(w, model.NotFound("用户不存在"))
		return
	}
	writeOK(w, u)
}

func (s *Server) handleUpdateUser(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in service.UpdateUserInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	u, ae := s.svc.UpdateUser(r.Context(), s.user(r), id, in, "")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, u)
}

func (s *Server) handleDeleteUser(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	if ae := s.svc.DeleteUser(r.Context(), s.user(r), id); ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]any{"deleted": true, "id": id})
}

func (s *Server) handleResetPassword(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in struct {
		NewPassword string `json:"newPassword"`
		Password    string `json:"password"`
	}
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.ResetPassword(r.Context(), s.user(r), id, firstNonEmpty(in.NewPassword, in.Password))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleGrantSuper(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	u, ae := s.svc.SetSuperAdmin(r.Context(), s.user(r), id, true)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, u)
}

func (s *Server) handleRevokeSuper(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	u, ae := s.svc.SetSuperAdmin(r.Context(), s.user(r), id, false)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, u)
}

func (s *Server) handleUserImportTemplate(w http.ResponseWriter, r *http.Request) {
	b, name, ae := s.svc.UserImportTemplate()
	if ae != nil {
		writeErr(w, ae)
		return
	}
	s.serveXLSX(w, r, b, name)
}

func (s *Server) handleUserImportPreview(w http.ResponseWriter, r *http.Request) {
	rd, closeFn, ae := s.openUpload(w, r)
	if ae != nil {
		closeFn()
		writeErr(w, ae)
		return
	}
	defer closeFn()
	res, ae := s.svc.PreviewUserImport(r.Context(), s.user(r), rd)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

type importCommitBody struct {
	PreviewToken      string `json:"previewToken"`
	PreviewTokenSnake string `json:"preview_token"`
	AllOrNothing      *bool  `json:"allOrNothing"`
	UniformPassword   string `json:"uniformPassword"`
	TemplateID        int64  `json:"templateId"`
}

func (s *Server) parseCommitBody(w http.ResponseWriter, r *http.Request) (tok string, allOrNothing bool, uniformPwd string, templateID int64, ae *model.AppError) {
	ct := r.Header.Get("Content-Type")
	allOrNothing = true // §3.6.1 / §3.6.3 default is ON unless explicitly disabled
	if len(ct) >= 19 && ct[:19] == "multipart/form-data" {
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			return "", false, "", 0, model.BadRequest("表单解析失败")
		}
		tok = firstNonEmpty(r.FormValue("previewToken"), r.FormValue("preview_token"))
		if raw := strings.TrimSpace(r.FormValue("allOrNothing")); raw != "" {
			allOrNothing = formOrJSONBool(raw)
		}
		uniformPwd = r.FormValue("uniformPassword")
		templateID, _ = strconv.ParseInt(r.FormValue("templateId"), 10, 64)
		return tok, allOrNothing, uniformPwd, templateID, nil
	}
	var in importCommitBody
	if ae := decodeJSON(w, r, &in); ae != nil {
		return "", false, "", 0, ae
	}
	tok = firstNonEmpty(in.PreviewToken, in.PreviewTokenSnake, r.URL.Query().Get("previewToken"), r.URL.Query().Get("token"))
	if in.AllOrNothing != nil {
		allOrNothing = *in.AllOrNothing
	}
	return tok, allOrNothing, in.UniformPassword, in.TemplateID, nil
}

func (s *Server) handleUserImportCommit(w http.ResponseWriter, r *http.Request) {
	tok, allOrNothing, uniformPwd, _, ae := s.parseCommitBody(w, r)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	if tok == "" {
		writeErr(w, model.BadRequest("缺少 previewToken（预校验标识）"))
		return
	}
	res, ae := s.svc.CommitUserImport(r.Context(), s.user(r), tok, allOrNothing, uniformPwd)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func previewTokenQuery(r *http.Request) string {
	return firstNonEmpty(r.URL.Query().Get("previewToken"), r.URL.Query().Get("preview_token"), r.URL.Query().Get("token"))
}

func (s *Server) handleUserImportPreviewReport(w http.ResponseWriter, r *http.Request) {
	b, name, ae := s.svc.UserImportPreviewXLSX(s.user(r), previewTokenQuery(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	s.serveXLSX(w, r, b, name)
}

func (s *Server) handleUserImportCredentials(w http.ResponseWriter, r *http.Request) {
	b, name, ae := s.svc.UserImportCredentialsXLSX(s.user(r), previewTokenQuery(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	s.serveXLSX(w, r, b, name)
}

// ---- Workspaces & Members ----

func (s *Server) handleListWorkspaces(w http.ResponseWriter, r *http.Request) {
	ws, ae := s.svc.ListWorkspaces(r.Context(), s.user(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]any{"items": ws})
}

func (s *Server) handleCreateWorkspace(w http.ResponseWriter, r *http.Request) {
	var in service.WorkspaceInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	ws, ae := s.svc.CreateWorkspace(r.Context(), s.user(r), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeCreated(w, ws)
}

func (s *Server) handleGetWorkspace(w http.ResponseWriter, r *http.Request) {
	access := s.access(r)
	ws := access.Workspace
	ws.MyRole = access.Role
	ws.IsAdmin = access.IsAdmin
	writeOK(w, ws)
}

func (s *Server) handleUpdateWorkspace(w http.ResponseWriter, r *http.Request) {
	access := s.access(r)
	var in service.WorkspaceInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	ws, ae := s.svc.UpdateWorkspace(r.Context(), s.user(r), access.Workspace.ID, in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, ws)
}

func (s *Server) handleListMembers(w http.ResponseWriter, r *http.Request) {
	items, ae := s.svc.ListMembers(r.Context(), s.access(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]any{"items": items})
}

func (s *Server) handleAddMember(w http.ResponseWriter, r *http.Request) {
	var in service.MemberInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	m, ae := s.svc.AddMember(r.Context(), s.user(r), s.access(r).Workspace.ID, in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeCreated(w, m)
}

func (s *Server) handleUpdateMemberRole(w http.ResponseWriter, r *http.Request) {
	uid, ae := pathID(r, "uid")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in struct {
		Role string `json:"role"`
	}
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	if ae := s.svc.UpdateMemberRole(r.Context(), s.user(r), s.access(r).Workspace.ID, uid, in.Role); ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]any{"ok": true, "role": model.NormalizeMemberRole(in.Role)})
}

func (s *Server) handleRemoveMember(w http.ResponseWriter, r *http.Request) {
	uid, ae := pathID(r, "uid")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	if ae := s.svc.RemoveMember(r.Context(), s.user(r), s.access(r).Workspace.ID, uid); ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]bool{"ok": true})
}

// ---- Templates ----

func (s *Server) handleListTemplates(w http.ResponseWriter, r *http.Request) {
	status := firstNonEmpty(r.URL.Query().Get("status"), "all")
	items, ae := s.svc.ListTemplates(r.Context(), s.access(r).Workspace.ID, status)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]any{"items": items})
}

func (s *Server) handleCreateTemplate(w http.ResponseWriter, r *http.Request) {
	var in service.TemplateInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	t, ae := s.svc.CreateTemplate(r.Context(), s.user(r), s.access(r), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeCreated(w, t)
}

func (s *Server) handleUpdateTemplate(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in service.TemplateInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	t, ae := s.svc.UpdateTemplate(r.Context(), s.user(r), s.access(r), id, in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, t)
}

func (s *Server) handlePreviewTemplate(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Blocks       []model.Block `json:"blocks"`
		PadWidth     int           `json:"padWidth"`
		SampleNumber int64         `json:"sampleNumber"`
	}
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.PreviewTemplate(in.Blocks, in.PadWidth, in.SampleNumber)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleArchiveTemplate(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	t, ae := s.svc.ArchiveTemplate(r.Context(), s.user(r), s.access(r), id)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, t)
}

func (s *Server) handleUnarchiveTemplate(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	t, ae := s.svc.UnarchiveTemplate(r.Context(), s.user(r), s.access(r), id)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, t)
}

func (s *Server) handleCloneTemplate(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	t, ae := s.svc.CloneTemplate(r.Context(), s.user(r), s.access(r), id, in.Name)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeCreated(w, t)
}

// ---- Applications ----

type appApplyResp struct {
	*model.Application
	ApplicationID int64 `json:"applicationId"`
}

func (s *Server) handleCreateApplication(w http.ResponseWriter, r *http.Request) {
	idem := r.Header.Get("Idempotency-Key")
	if idem == "" {
		idem = r.Header.Get("Idempotency_Key")
	}
	var in service.ApplyInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	app, ae := s.svc.Apply(r.Context(), s.user(r), s.access(r), in, idem)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	resp := appApplyResp{Application: app, ApplicationID: app.ID}
	if app.Replayed {
		writeOK(w, resp)
		return
	}
	writeCreated(w, resp)
}

func (s *Server) handleListApplications(w http.ResponseWriter, r *http.Request) {
	q := appListQueryFromRequest(r)
	res, ae := s.svc.ListApplications(r.Context(), s.user(r), s.access(r), q)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleGetApplication(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	app, ae := s.svc.GetApplication(r.Context(), s.user(r), s.access(r), id)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, app)
}

func (s *Server) handleUpdateApplication(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in service.UpdateApplicationInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	app, ae := s.svc.UpdateApplication(r.Context(), s.user(r), s.access(r), id, in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, app)
}

func (s *Server) handleCancelApplication(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	app, ae := s.svc.CancelApplication(r.Context(), s.user(r), s.access(r), id)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, app)
}

func (s *Server) handleApproveApplication(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in service.ReviewInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	app, ae := s.svc.ApproveApplication(r.Context(), s.user(r), s.access(r), id, in.Comment)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, app)
}

func (s *Server) handleRejectApplication(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in service.ReviewInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	app, ae := s.svc.RejectApplication(r.Context(), s.user(r), s.access(r), id, firstNonEmpty(in.Comment, in.Reason))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, app)
}

func (s *Server) handleVoidApplication(w http.ResponseWriter, r *http.Request) {
	id, ae := pathID(r, "id")
	if ae != nil {
		writeErr(w, ae)
		return
	}
	var in service.ReviewInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	app, ae := s.svc.VoidApplication(r.Context(), s.user(r), s.access(r), id, firstNonEmpty(in.Reason, in.Comment))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, app)
}

func (s *Server) handleBatchReview(w http.ResponseWriter, r *http.Request) {
	var in service.BatchReviewInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.BatchReview(r.Context(), s.user(r), s.access(r), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handlePoolStats(w http.ResponseWriter, r *http.Request) {
	tplID := int64Param(r, "templateId")
	st, list, ae := s.svc.PoolStats(r.Context(), s.access(r), tplID)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	if st != nil {
		writeOK(w, st)
		return
	}
	writeOK(w, map[string]any{"items": list})
}

// ---- History Import & Export ----

func (s *Server) handleHistoryTemplate(w http.ResponseWriter, r *http.Request) {
	tplID := int64Param(r, "templateId")
	if tplID <= 0 {
		writeErr(w, model.BadRequest("请先选择目标模板（templateId）"))
		return
	}
	b, name, ae := s.svc.HistoryTemplateXLSX(r.Context(), s.access(r), tplID)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	s.serveXLSX(w, r, b, name)
}

func (s *Server) handleHistoryPreview(w http.ResponseWriter, r *http.Request) {
	tplID := int64Param(r, "templateId")
	if tplID <= 0 {
		tplID, _ = strconv.ParseInt(r.FormValue("templateId"), 10, 64)
	}
	if tplID <= 0 {
		writeErr(w, model.BadRequest("请先选择目标模板（templateId）"))
		return
	}
	rd, closeFn, ae := s.openUpload(w, r)
	if ae != nil {
		closeFn()
		writeErr(w, ae)
		return
	}
	defer closeFn()
	res, ae := s.svc.PreviewHistoryImport(r.Context(), s.user(r), s.access(r), tplID, rd)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleHistoryCommit(w http.ResponseWriter, r *http.Request) {
	tok, allOrNothing, _, tplIDBody, ae := s.parseCommitBody(w, r)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	tplID := int64Param(r, "templateId")
	if tplID <= 0 {
		tplID = tplIDBody
	}
	if tplID <= 0 {
		writeErr(w, model.BadRequest("缺少目标模板参数（templateId）"))
		return
	}
	if tok == "" {
		writeErr(w, model.BadRequest("缺少 previewToken（预校验标识）"))
		return
	}
	res, ae := s.svc.CommitHistoryImport(r.Context(), s.user(r), s.access(r), tplID, tok, allOrNothing)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleHistoryPreviewReport(w http.ResponseWriter, r *http.Request) {
	b, name, ae := s.svc.HistoryImportPreviewXLSX(s.user(r), s.access(r), previewTokenQuery(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	s.serveXLSX(w, r, b, name)
}

func (s *Server) handleExportApplications(w http.ResponseWriter, r *http.Request) {
	q := appListQueryFromRequest(r)
	res, ae := s.svc.ExportApplications(r.Context(), s.user(r), s.access(r), q)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	s.serveXLSXPath(w, r, res.FilePath, res.FileName, res.Rows)
}

func (s *Server) handleExportApplicationsPost(w http.ResponseWriter, r *http.Request) {
	var in struct {
		TemplateIDs []int64  `json:"templateIds"`
		Statuses    []string `json:"statuses"`
		From        string   `json:"from"`
		To          string   `json:"to"`
		ApplicantKw string   `json:"applicantKw"`
		Keyword     string   `json:"keyword"`
		IsImported  string   `json:"isImported"`
	}
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	q := service.AppListQuery{
		TemplateIDs: in.TemplateIDs, Statuses: in.Statuses,
		From: in.From, To: in.To, ApplicantKw: in.ApplicantKw, Keyword: in.Keyword,
		IsImported: parseBoolish(in.IsImported),
	}
	res, ae := s.svc.ExportApplications(r.Context(), s.user(r), s.access(r), q)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	// Return JSON with download URL for POST callers that expect metadata.
	if r.Header.Get("X-Response-Format") == "json" {
		writeOK(w, res)
		return
	}
	s.serveXLSXPath(w, r, res.FilePath, res.FileName, res.Rows)
}

// ---- Audit, Backup, Seed ----

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	page, ps := pageParams(r)
	q := service.AuditQuery{
		From: r.URL.Query().Get("from"), To: r.URL.Query().Get("to"),
		ActorID: int64Param(r, "actorId"), ActorKw: r.URL.Query().Get("actorKw"),
		WorkspaceID: int64Param(r, "workspaceId"), Action: r.URL.Query().Get("action"),
		Category: r.URL.Query().Get("category"), TargetType: r.URL.Query().Get("targetType"),
		TargetID: int64Param(r, "targetId"), Keyword: r.URL.Query().Get("keyword"),
		Page: page, PageSize: ps,
	}
	res, ae := s.svc.ListAuditLogs(r.Context(), s.user(r), q)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleExportAudit(w http.ResponseWriter, r *http.Request) {
	q := service.AuditQuery{
		From: r.URL.Query().Get("from"), To: r.URL.Query().Get("to"),
		ActorID: int64Param(r, "actorId"), ActorKw: r.URL.Query().Get("actorKw"),
		WorkspaceID: int64Param(r, "workspaceId"), Action: r.URL.Query().Get("action"),
		Category: r.URL.Query().Get("category"), TargetType: r.URL.Query().Get("targetType"),
		TargetID: int64Param(r, "targetId"), Keyword: r.URL.Query().Get("keyword"),
	}
	res, ae := s.svc.ExportAuditLogs(r.Context(), s.user(r), q)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	s.serveXLSXPath(w, r, res.FilePath, res.FileName, res.Rows)
}

func (s *Server) handleCleanupAudit(w http.ResponseWriter, r *http.Request) {
	var in service.AuditCleanupInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.CleanupAuditLogs(r.Context(), s.user(r), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleManualBackup(w http.ResponseWriter, r *http.Request) {
	res, ae := s.svc.ManualBackup(r.Context(), s.user(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleListBackups(w http.ResponseWriter, r *http.Request) {
	res, ae := s.svc.ListBackups(r.Context(), s.user(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, map[string]any{"items": res})
}

func (s *Server) handleSeedStatus(w http.ResponseWriter, r *http.Request) {
	res, ae := s.svc.SeedStatus(r.Context(), s.user(r))
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleSeedGenerate(w http.ResponseWriter, r *http.Request) {
	var in service.SeedConfigInput
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.GenerateSeed(r.Context(), s.user(r), in)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}

func (s *Server) handleSeedPurge(w http.ResponseWriter, r *http.Request) {
	var in struct {
		BatchID int64 `json:"batchId"`
	}
	if ae := decodeJSON(w, r, &in); ae != nil {
		writeErr(w, ae)
		return
	}
	res, ae := s.svc.PurgeSeed(r.Context(), s.user(r), in.BatchID)
	if ae != nil {
		writeErr(w, ae)
		return
	}
	writeOK(w, res)
}
