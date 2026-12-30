package service

import (
	"context"
	"fmt"
	"io"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/auth"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/excel"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

func (s *Service) UserImportTemplate() ([]byte, string, *model.AppError) {
	b, err := excel.BuildUserTemplate()
	if err != nil {
		return nil, "", model.Internal(err)
	}
	return b, "用户批量导入模板.xlsx", nil
}

func importRoleLabel(r string) string {
	switch r {
	case model.RoleSuperAdmin:
		return "超级管理员"
	case model.RoleWorkspaceAdmin:
		return "工作区管理员"
	default:
		return "普通用户"
	}
}

func (s *Service) PreviewUserImport(ctx context.Context, actor *model.User, r io.Reader) (*model.UserImportPreview, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可批量导入用户")
	}
	rows, skipped, err := excel.ParseUserRows(r)
	if err != nil {
		return nil, model.WrapError(err)
	}

	byUsername := map[string][]int{}
	for i := range rows {
		u := model.NormalizeUsername(rows[i].Username)
		rows[i].Username = u
		rows[i].DisplayName = trimSpace(rows[i].DisplayName)
		rows[i].Workspace = trimSpace(rows[i].Workspace)
		if u != "" {
			byUsername[u] = append(byUsername[u], i)
		}
	}

	wsMap, err := repo.ListAllWorkspaceNames(ctx, s.DB.Read)
	if err != nil {
		return nil, model.Internal(err)
	}
	existingUsers, err := repo.UsersByUsernames(ctx, s.DB.Read, mapKeysStrings(byUsername))
	if err != nil {
		return nil, model.Internal(err)
	}

	passCount, warnCount, failCount, superCount := 0, 0, 0, 0
	for i := range rows {
		rw := &rows[i]
		var errs, warns []string

		if model.RuneLen(rw.DisplayName) < 1 || model.RuneLen(rw.DisplayName) > 50 {
			errs = append(errs, "用户名称不能为空且长度须为 1–50 字符")
		}
		if rw.Username == "" {
			errs = append(errs, "用户账号不能为空")
		} else if !model.ValidUsername(rw.Username) {
			errs = append(errs, "用户账号格式不合法（须为 4–32 位字母、数字、下划线、点或中划线）")
		}

		role, roleOK := model.NormalizeImportRole(rw.RoleInput)
		if !roleOK {
			errs = append(errs, fmt.Sprintf("角色「%s」不合法", rw.RoleInput))
		}
		rw.Role = role
		rw.RoleLabel = importRoleLabel(role)
		rw.GrantSuper = roleOK && role == model.RoleSuperAdmin

		needWS := role == model.RoleWorkspaceAdmin && roleOK
		if rw.Workspace == "" {
			if needWS {
				errs = append(errs, "角色为「工作区管理员」时必须填写所属工作区")
			}
		} else {
			ws, found := wsMap[rw.Workspace]
			if !found {
				errs = append(errs, fmt.Sprintf("工作区%q不存在", rw.Workspace))
			} else if ws.Status != model.WorkspaceActive {
				errs = append(errs, fmt.Sprintf("工作区%q已停用，不可加入新成员", rw.Workspace))
			} else {
				wid := ws.ID
				rw.WorkspaceID = &wid
			}
		}

		if dupIdxs, ok := byUsername[rw.Username]; rw.Username != "" && ok && len(dupIdxs) > 1 {
			others := []string{}
			for _, idx := range dupIdxs {
				if idx != i {
					others = append(others, fmt.Sprint(rows[idx].Row))
				}
			}
			errs = append(errs, fmt.Sprintf("账号在文件内重复（第 %s 行）", strings.Join(others, "、")))
		}
		if eu, exists := existingUsers[rw.Username]; exists && rw.Username != "" {
			st := "启用中"
			if !eu.IsActive {
				st = "已停用"
			}
			errs = append(errs, fmt.Sprintf("账号已存在（显示名：%s，状态：%s）", eu.DisplayName, st))
		}

		if rw.GrantSuper {
			msg := "将授予系统最高权限（超级管理员），请确认"
			if rw.WorkspaceID != nil {
				msg += "，并加入工作区「" + rw.Workspace + "」"
			}
			warns = append(warns, msg)
		}

		rw.Errors = nonNilStrings(errs)
		rw.Warnings = nonNilStrings(warns)
		switch {
		case len(errs) > 0:
			rw.Result = "fail"
			rw.Message = strings.Join(errs, "；")
			failCount++
		case len(warns) > 0:
			rw.Result = "warning"
			rw.Message = strings.Join(warns, "；")
			warnCount++
			if rw.GrantSuper {
				superCount++
			}
		default:
			rw.Result = "pass"
			rw.Message = "—"
			passCount++
		}
	}

	now := time.Now()
	tok, err := auth.GenerateToken()
	if err != nil {
		return nil, model.Internal(err)
	}
	report := &model.UserImportPreview{
		Token: tok, ExpiresAt: utcStr(now.Add(30 * time.Minute)),
		TotalRows: len(rows), PassCount: passCount, WarningCount: warnCount, FailCount: failCount,
		ValidCount: passCount + warnCount, SuperAdminCount: superCount, SkippedExamples: skipped, Rows: rows,
	}
	s.previewMu.Lock()
	s.sweepUserPreviewsLocked(now)
	s.userPreviews[tok] = &userPreviewCache{
		report: report, actorID: actor.ID, createdAt: now, expiresAt: now.Add(30 * time.Minute),
	}
	s.previewMu.Unlock()
	return report, nil
}

func (s *Service) sweepUserPreviewsLocked(now time.Time) {
	for k, v := range s.userPreviews {
		if now.After(v.expiresAt) {
			delete(s.userPreviews, k)
		}
	}
}

func (s *Service) getUserPreviewForActor(actorID int64, token string) (*userPreviewCache, *model.AppError) {
	s.previewMu.Lock()
	defer s.previewMu.Unlock()
	now := time.Now()
	s.sweepUserPreviewsLocked(now)
	e, ok := s.userPreviews[token]
	if !ok || now.After(e.expiresAt) {
		return nil, model.BadRequest("预校验结果不存在或已过期（有效期 30 分钟），请重新上传文件")
	}
	if e.actorID != actorID {
		return nil, model.Forbidden("不能使用其他操作员创建的预校验结果")
	}
	return e, nil
}

func (s *Service) CommitUserImport(ctx context.Context, actor *model.User, token string, allOrNothing bool, uniformPassword string) (*model.UserImportCommitResult, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可执行用户导入")
	}
	entry, ae := s.getUserPreviewForActor(actor.ID, token)
	if ae != nil {
		return nil, ae
	}
	// Serialize concurrent commits for the same previewToken (idempotent replay).
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if entry.commitResult != nil {
		cp := *entry.commitResult
		cp.Replayed = true
		return &cp, nil
	}

	validRows := make([]model.UserPreviewRow, 0, len(entry.report.Rows))
	for _, r := range entry.report.Rows {
		if r.Result != "fail" {
			validRows = append(validRows, r)
		}
	}

	// All bcrypt hashing happens BEFORE starting the write transaction (§4.3).
	hashes := make([]string, len(validRows))
	passwords := make([]string, len(validRows))
	if uniformPassword != "" {
		if pe := auth.ValidatePasswordPolicy(uniformPassword); pe != nil {
			return nil, pe
		}
		h, err := auth.HashPassword(uniformPassword, s.Cfg.Auth.BcryptCost)
		if err != nil {
			return nil, model.Internal(err)
		}
		for i := range hashes {
			hashes[i] = h
			passwords[i] = uniformPassword
		}
	} else {
		for i := range passwords {
			passwords[i] = auth.RandomPassword(12)
		}
		workers := runtime.NumCPU()
		if workers > 8 {
			workers = 8
		}
		if workers < 1 {
			workers = 1
		}
		var wg sync.WaitGroup
		jobs := make(chan int)
		var hashErr error
		var herrMu sync.Mutex
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for idx := range jobs {
					h, err := auth.HashPassword(passwords[idx], s.Cfg.Auth.BcryptCost)
					if err != nil {
						herrMu.Lock()
						hashErr = err
						herrMu.Unlock()
						continue
					}
					hashes[idx] = h
				}
			}()
		}
		for i := range validRows {
			jobs <- i
		}
		close(jobs)
		wg.Wait()
		if hashErr != nil {
			return nil, model.Internal(hashErr)
		}
	}

	start := time.Now()
	result := &model.UserImportCommitResult{
		AllOrNothing: allOrNothing, Failures: []model.UserImportFailure{},
		Credentials: []model.ImportedCredential{}, PreviewToken: token,
	}
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		names := make([]string, len(validRows))
		for i, r := range validRows {
			names[i] = r.Username
		}
		freshUsers, err := repo.UsersByUsernames(tctx, q, names)
		if err != nil {
			return err
		}
		freshWS, err := repo.ListAllWorkspaceNames(tctx, q)
		if err != nil {
			return err
		}
		wsByID := map[int64]model.Workspace{}
		for _, w := range freshWS {
			wsByID[w.ID] = w
		}

		nowStr := utcStr(s.now(tctx))
		aid := actor.ID
		var failSummary []string
		for i, r := range validRows {
			var conflictReason string
			if _, exists := freshUsers[r.Username]; exists {
				conflictReason = "账号已存在（预校验后被创建或导入）"
			} else if r.WorkspaceID != nil {
				ws, ok := wsByID[*r.WorkspaceID]
				if !ok {
					conflictReason = "所属工作区已不存在"
				} else if ws.Status != model.WorkspaceActive {
					conflictReason = "所属工作区已停用"
				}
			}
			if conflictReason != "" {
				if allOrNothing {
					return model.Conflict(fmt.Sprintf("开启「全部通过才导入」且导入前校验发现冲突：第 %d 行（%s）%s，已整单回滚", r.Row, r.Username, conflictReason))
				}
				result.Failures = append(result.Failures, model.UserImportFailure{Row: r.Row, Username: r.Username, Reason: conflictReason})
				if len(failSummary) < 50 {
					failSummary = append(failSummary, fmt.Sprintf("第%d行 %s：%s", r.Row, r.Username, conflictReason))
				}
				continue
			}

			u := &model.User{
				Username: r.Username, DisplayName: r.DisplayName, PasswordHash: hashes[i],
				IsSuperAdmin: r.GrantSuper, IsActive: true, TokenVersion: 0, CreatedAt: nowStr, UpdatedAt: nowStr,
			}
			if _, err := repo.InsertUser(tctx, q, u); err != nil {
				return err // UNIQUE index is the final concurrency backstop
			}
			roleLabel := r.RoleLabel
			if r.WorkspaceID != nil {
				mRole := model.RoleMember
				if r.Role == model.RoleWorkspaceAdmin || r.Role == model.RoleSuperAdmin {
					mRole = model.RoleWorkspaceAdmin
				}
				if err := repo.InsertMember(tctx, q, *r.WorkspaceID, u.ID, mRole, nowStr); err != nil {
					return err
				}
			}
			tid := u.ID
			if err := s.auditQ(tctx, q, audit.Entry{
				ActorID: &aid, Action: audit.UserCreate, TargetType: "user", TargetID: &tid,
				Detail: map[string]any{
					"username": u.Username, "displayName": u.DisplayName, "isSuperAdmin": u.IsSuperAdmin,
					"role": r.Role, "roleLabel": roleLabel, "workspaceId": r.WorkspaceID,
					"source": "user_batch_import", "password": "***",
				},
			}); err != nil {
				return err
			}
			result.Credentials = append(result.Credentials, model.ImportedCredential{
				Username: u.Username, DisplayName: u.DisplayName, InitialPassword: passwords[i],
			})
		}

		result.ImportedCount = len(result.Credentials)
		result.SkippedCount = len(result.Failures)
		result.FailedCount = entry.report.FailCount
		result.ElapsedMs = time.Since(start).Milliseconds()
		result.ReportAvailable = true

		wid := (*int64)(nil)
		return s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: wid, ActorID: &aid, Action: audit.UserImport, TargetType: "user",
			Detail: map[string]any{
				"importedCount": result.ImportedCount, "commitSkippedCount": result.SkippedCount,
				"previewFailedCount": entry.report.FailCount, "previewTotalRows": entry.report.TotalRows,
				"allOrNothing": allOrNothing, "failuresSummary": failSummary,
			},
		})
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	entry.commitResult = result
	cp := *result
	return &cp, nil
}

func (s *Service) UserImportPreviewXLSX(actor *model.User, token string) ([]byte, string, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, "", model.Forbidden("仅超级管理员可下载导入报告")
	}
	entry, ae := s.getUserPreviewForActor(actor.ID, token)
	if ae != nil {
		return nil, "", ae
	}
	b, err := excel.BuildUserPreviewReportXLSX(entry.report)
	if err != nil {
		return nil, "", model.Internal(err)
	}
	return b, "用户导入预校验报告.xlsx", nil
}

func (s *Service) UserImportCredentialsXLSX(actor *model.User, token string) ([]byte, string, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, "", model.Forbidden("仅超级管理员可下载账号凭证")
	}
	entry, ae := s.getUserPreviewForActor(actor.ID, token)
	if ae != nil {
		return nil, "", ae
	}
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if entry.commitResult == nil {
		return nil, "", model.BadRequest("该批次尚未完成导入，请先确认导入")
	}
	b, err := excel.BuildCredentialsXLSX(entry.commitResult.Credentials)
	if err != nil {
		return nil, "", model.Internal(err)
	}
	return b, "导入账号初始密码凭证.xlsx", nil
}
