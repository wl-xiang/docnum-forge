package service

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/excel"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

func uniqueFilePath(dir, baseName string) string {
	p := filepath.Join(dir, baseName)
	if _, err := os.Stat(p); os.IsNotExist(err) {
		return p
	}
	ext := filepath.Ext(baseName)
	stem := baseName[:len(baseName)-len(ext)]
	ts := time.Now().Format("150405")
	candidate := filepath.Join(dir, fmt.Sprintf("%s_%s%s", stem, ts, ext))
	for i := 2; ; i++ {
		if _, err := os.Stat(candidate); os.IsNotExist(err) {
			return candidate
		}
		candidate = filepath.Join(dir, fmt.Sprintf("%s_%s_%d%s", stem, ts, i, ext))
	}
}

type ExportResult struct {
	FileName string `json:"fileName"`
	FilePath string `json:"filePath"`
	Rows     int64  `json:"rows"`
}

func (s *Service) ExportApplications(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, query AppListQuery) (*ExportResult, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可导出文号记录")
	}
	f, ae := s.buildAppFilter(access, actor, query)
	if ae != nil {
		return nil, ae
	}
	countF := f
	countF.Page, countF.PageSize = 1, 1
	_, total, err := repo.ListApplications(ctx, s.DB.Read, countF)
	if err != nil {
		return nil, model.Internal(err)
	}
	if total > 50000 {
		return nil, model.BadRequest(fmt.Sprintf("符合条件的记录共 %d 条，超过单次导出上限 50,000 条，请缩小筛选范围", total))
	}

	loc := s.Cfg.Location()
	exportDir := filepath.Join(s.DB.DataDir, "exports")
	if err := os.MkdirAll(exportDir, 0o755); err != nil {
		return nil, model.Internal(err)
	}
	baseName := fmt.Sprintf("文号记录_%s_%s.xlsx", sanitizeFileName(access.Workspace.Name), time.Now().In(loc).Format("200601021504"))
	fullPath := uniqueFilePath(exportDir, baseName)
	downloadName := filepath.Base(fullPath)

	headers := []string{"序号", "完整文号", "模板名称", "发文标题", "申请人", "申请时间", "审核人", "批准时间", "状态", "审核意见", "数据来源"}
	widths := []float64{8, 28, 26, 42, 16, 21, 14, 21, 12, 30, 12}
	exp, err := excel.NewStreamExporter("文号记录", fullPath, headers, widths)
	if err != nil {
		return nil, model.Internal(err)
	}

	rowNum := 0
	_, streamErr := repo.IterateApplications(ctx, s.DB.Read, f, func(a *model.Application) error {
		rowNum++
		applied := excel.FormatLocal(a.AppliedAt, loc)
		approved := ""
		if a.ReviewedAt != nil {
			approved = excel.FormatLocal(*a.ReviewedAt, loc)
		}
		src := "线上申请"
		if a.IsImported {
			src = "历史导入"
		}
		comment := a.ReviewComment
		if a.Status == model.StatusVoided && a.VoidReason != "" {
			comment = "作废原因：" + a.VoidReason + func() string {
				if a.ReviewComment != "" {
					return "；原审核意见：" + a.ReviewComment
				}
				return ""
			}()
		}
		return exp.AddStrings([]string{
			strconv.Itoa(rowNum), a.Display, a.Template.Name, a.Title, a.ApplicantName,
			applied, a.ReviewerName, approved, model.StatusLabel(a.Status), comment, src,
		})
	})
	if streamErr != nil {
		_ = exp.Close(false)
		_ = os.Remove(fullPath)
		return nil, model.Internal(streamErr)
	}
	if err := exp.Close(true); err != nil {
		_ = os.Remove(fullPath)
		return nil, model.Internal(err)
	}

	aid := actor.ID
	wid := access.Workspace.ID
	if err := s.auditOutside(ctx, audit.Entry{
		WorkspaceID: &wid, ActorID: &aid, Action: audit.ExportGenerate, TargetType: "workspace", TargetID: &wid,
		Detail: map[string]any{
			"exportType": "applications", "workspaceId": wid, "workspaceName": access.Workspace.Name,
			"filters": map[string]any{
				"templateIds": f.TemplateIDs, "statuses": f.Statuses, "from": query.From, "to": query.To,
				"applicant": query.ApplicantKw, "keyword": query.Keyword, "isImported": query.IsImported,
			},
			"rows": rowNum, "fileName": downloadName,
		},
	}); err != nil {
		return nil, model.Internal(err)
	}
	return &ExportResult{FileName: downloadName, FilePath: fullPath, Rows: int64(rowNum)}, nil
}

type AuditQuery struct {
	From        string `json:"from"`
	To          string `json:"to"`
	ActorID     int64  `json:"actorId"`
	ActorKw     string `json:"actorKw"`
	WorkspaceID int64  `json:"workspaceId"`
	Action      string `json:"action"`
	Category    string `json:"category"`
	TargetType  string `json:"targetType"`
	TargetID    int64  `json:"targetId"`
	Keyword     string `json:"keyword"`
	Page        int    `json:"page"`
	PageSize    int    `json:"pageSize"`
}

func (s *Service) buildAuditFilter(actor *model.User, query AuditQuery) (repo.AuditFilter, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return repo.AuditFilter{}, model.Forbidden("仅超级管理员可查看审计日志")
	}
	from, ae := s.parseBound(query.From, false)
	if ae != nil {
		return repo.AuditFilter{}, ae
	}
	to, ae := s.parseBound(query.To, true)
	if ae != nil {
		return repo.AuditFilter{}, ae
	}
	f := repo.AuditFilter{
		From: from, To: to, ActorKw: query.ActorKw, Action: trimSpace(query.Action),
		Category: trimSpace(query.Category), TargetType: trimSpace(query.TargetType),
		Keyword: trimSpace(query.Keyword), Page: query.Page, PageSize: query.PageSize,
	}
	if query.ActorID > 0 {
		v := query.ActorID
		f.ActorID = &v
	}
	if query.WorkspaceID > 0 {
		v := query.WorkspaceID
		f.WorkspaceID = &v
	}
	if query.TargetID > 0 {
		v := query.TargetID
		f.TargetID = &v
	}
	return f, nil
}

func (s *Service) ListAuditLogs(ctx context.Context, actor *model.User, query AuditQuery) (*model.Page[model.AuditLog], *model.AppError) {
	f, ae := s.buildAuditFilter(actor, query)
	if ae != nil {
		return nil, ae
	}
	items, total, err := repo.ListAuditLogs(ctx, s.DB.Read, f)
	if err != nil {
		return nil, model.Internal(err)
	}
	p := query.Page
	if p < 1 {
		p = 1
	}
	ps := query.PageSize
	if ps < 1 {
		ps = 20
	}
	if ps > 100 {
		ps = 100
	}
	return &model.Page[model.AuditLog]{Items: items, Total: total, Page: p, PageSize: ps}, nil
}

func (s *Service) ExportAuditLogs(ctx context.Context, actor *model.User, query AuditQuery) (*ExportResult, *model.AppError) {
	f, ae := s.buildAuditFilter(actor, query)
	if ae != nil {
		return nil, ae
	}
	countF := f
	countF.Page, countF.PageSize = 1, 1
	_, total, err := repo.ListAuditLogs(ctx, s.DB.Read, countF)
	if err != nil {
		return nil, model.Internal(err)
	}
	if total > 50000 {
		return nil, model.BadRequest(fmt.Sprintf("符合条件的审计记录共 %d 条，超过单次导出上限 50,000 条，请缩小时间范围", total))
	}

	loc := s.Cfg.Location()
	exportDir := filepath.Join(s.DB.DataDir, "exports")
	fullPath := uniqueFilePath(exportDir, fmt.Sprintf("审计日志_%s.xlsx", time.Now().In(loc).Format("200601021504")))
	headers := []string{"序号", "时间", "操作人", "工作区", "动作", "目标类型", "目标ID", "详情(JSON)", "IP"}
	widths := []float64{8, 21, 16, 20, 26, 14, 10, 70, 18}
	exp, err := excel.NewStreamExporter("审计日志", fullPath, headers, widths)
	if err != nil {
		return nil, model.Internal(err)
	}
	rowNum := 0
	_, streamErr := repo.IterateAuditLogs(ctx, s.DB.Read, f, func(a *model.AuditLog) error {
		rowNum++
		tid := ""
		if a.TargetID != nil {
			tid = strconv.FormatInt(*a.TargetID, 10)
		}
		return exp.AddStrings([]string{
			strconv.Itoa(rowNum), excel.FormatLocal(a.CreatedAt, loc), a.ActorName, a.WorkspaceName,
			a.Action, a.TargetType, tid, a.Detail, a.IP,
		})
	})
	if streamErr != nil {
		_ = exp.Close(false)
		_ = os.Remove(fullPath)
		return nil, model.Internal(streamErr)
	}
	if err := exp.Close(true); err != nil {
		_ = os.Remove(fullPath)
		return nil, model.Internal(err)
	}
	aid := actor.ID
	_ = s.auditOutside(ctx, audit.Entry{
		ActorID: &aid, Action: audit.ExportGenerate, TargetType: "audit_log",
		Detail: map[string]any{"exportType": "audit_logs", "rows": rowNum, "fileName": filepath.Base(fullPath)},
	})
	return &ExportResult{FileName: filepath.Base(fullPath), FilePath: fullPath, Rows: int64(rowNum)}, nil
}

type AuditCleanupInput struct {
	OlderThanDays int  `json:"olderThanDays"`
	Confirm       bool `json:"confirm"`
}

type AuditCleanupResult struct {
	DeletedCount int64  `json:"deletedCount"`
	Cutoff       string `json:"cutoff"`
	ArchiveFile  string `json:"archiveFile"` // path inside Data/backups
}

func (s *Service) CleanupAuditLogs(ctx context.Context, actor *model.User, in AuditCleanupInput) (*AuditCleanupResult, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可执行审计归档清理")
	}
	if !in.Confirm {
		return nil, model.BadRequest("请确认归档清理（confirm=true）后再执行")
	}
	days := in.OlderThanDays
	if days <= 0 {
		days = s.Cfg.App.AuditRetentionDays
	}
	if days < 1 {
		return nil, model.BadRequest("保留天数必须 ≥ 1 天")
	}
	cutoffTime := s.now(ctx).Add(-time.Duration(days) * 24 * time.Hour).UTC()
	cutoff := utcStr(cutoffTime)

	count, err := repo.CountAuditOlderThan(ctx, s.DB.Read, cutoff)
	if err != nil {
		return nil, model.Internal(err)
	}
	out := &AuditCleanupResult{Cutoff: cutoff, DeletedCount: count}
	if count == 0 {
		return out, nil
	}

	// Step 1: Archive matching audit rows to Data/backups BEFORE any deletion.
	backupDir := filepath.Join(s.DB.DataDir, "backups")
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		return nil, model.Internal(err)
	}
	archiveName := fmt.Sprintf("audit-archive-%s.xlsx", time.Now().Format("20060102-150405"))
	archivePath := filepath.Join(backupDir, archiveName)
	loc := s.Cfg.Location()
	headers := []string{"原ID", "时间", "操作人", "工作区", "动作", "目标类型", "目标ID", "详情(JSON)", "IP"}
	exp, err := excel.NewStreamExporter("审计归档", archivePath, headers, []float64{10, 21, 16, 20, 26, 14, 10, 70, 18})
	if err != nil {
		return nil, model.Internal(err)
	}
	_, streamErr := repo.IterateAuditOlderThan(ctx, s.DB.Read, cutoff, func(a *model.AuditLog) error {
		tid := ""
		if a.TargetID != nil {
			tid = strconv.FormatInt(*a.TargetID, 10)
		}
		return exp.AddStrings([]string{
			strconv.FormatInt(a.ID, 10), excel.FormatLocal(a.CreatedAt, loc), a.ActorName, a.WorkspaceName,
			a.Action, a.TargetType, tid, a.Detail, a.IP,
		})
	})
	if streamErr != nil {
		_ = exp.Close(false)
		_ = os.Remove(archivePath)
		return nil, model.Internal(streamErr)
	}
	if err := exp.Close(true); err != nil {
		_ = os.Remove(archivePath)
		return nil, model.Internal(err)
	}
	out.ArchiveFile = archivePath

	// Step 2: Delete in a transaction and write the cleanup audit record.
	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		deleted, err := repo.DeleteAuditOlderThan(tctx, q, cutoff)
		if err != nil {
			return err
		}
		out.DeletedCount = deleted
		aid := actor.ID
		return s.auditQ(tctx, q, audit.Entry{
			ActorID: &aid, Action: audit.SystemAuditCleanup, TargetType: "audit_log",
			Detail: map[string]any{"deletedCount": deleted, "cutoff": cutoff, "archiveFile": archiveName, "retentionDays": days},
		})
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return out, nil
}
