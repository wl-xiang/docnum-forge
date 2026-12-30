package service

import (
	"context"
	"fmt"
	"io"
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

var (
	sanitizeNameReplacer = strings.NewReplacer("/", "_", `\`, "_", ":", "_", "*", "_", "?", "_", `"`, "_", "<", "_", ">", "_", "|", "_")
)

func sanitizeFileName(name string) string {
	n := sanitizeNameReplacer.Replace(strings.TrimSpace(name))
	n = strings.Map(func(r rune) rune {
		if r < 32 {
			return -1
		}
		return r
	}, n)
	r := []rune(n)
	if len(r) > 80 {
		n = string(r[:80])
	}
	return n
}

func (s *Service) loadActiveImportTemplate(ctx context.Context, access *model.WorkspaceAccess, templateID int64) (*model.Template, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可执行历史导入")
	}
	tpl, err := repo.GetTemplateByID(ctx, s.DB.Read, access.Workspace.ID, templateID)
	if err != nil {
		return nil, model.Internal(err)
	}
	if tpl == nil {
		return nil, model.NotFound("目标模板不存在")
	}
	if tpl.Status != model.TemplateActive {
		return nil, model.Conflict("该模板已归档，请先取消归档后再导入")
	}
	if access.Workspace.Status != model.WorkspaceActive {
		return nil, model.Conflict("当前工作区已停用，不可导入历史文号，请先启用工作区")
	}
	return tpl, nil
}

func (s *Service) HistoryTemplateXLSX(ctx context.Context, access *model.WorkspaceAccess, templateID int64) ([]byte, string, *model.AppError) {
	tpl, ae := s.loadActiveImportTemplate(ctx, access, templateID)
	if ae != nil {
		return nil, "", ae
	}
	b, err := excel.BuildHistoryTemplate(tpl.Name, tpl.Blocks, tpl.PadWidth)
	if err != nil {
		return nil, "", model.Internal(err)
	}
	return b, fmt.Sprintf("历史文号导入_%s.xlsx", sanitizeFileName(tpl.Name)), nil
}

func (s *Service) PreviewHistoryImport(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, templateID int64, r io.Reader) (*model.HistoryImportPreview, *model.AppError) {
	tpl, ae := s.loadActiveImportTemplate(ctx, access, templateID)
	if ae != nil {
		return nil, ae
	}
	rawSeqs, rows, skipped, err := excel.ParseHistoryRows(r)
	if err != nil {
		return nil, model.WrapError(err)
	}

	// Parse seqs and count duplicates within file.
	seqGroups := map[int64][]int{}
	var validSeqs []int64
	acctSet := map[string]bool{}
	var accts []string
	for i := range rows {
		raw := strings.TrimSpace(rawSeqs[i])
		if seq, ok := excel.ParseSeq(raw); ok {
			rows[i].Seq = seq
			rows[i].SeqValid = true
			seqGroups[seq] = append(seqGroups[seq], i)
			validSeqs = append(validSeqs, seq)
		}
		if rows[i].ApplicantAcct != "" && !acctSet[rows[i].ApplicantAcct] {
			acctSet[rows[i].ApplicantAcct] = true
			accts = append(accts, rows[i].ApplicantAcct)
		}
	}

	wsID := access.Workspace.ID
	existingNums, err := repo.ExistingNumbers(ctx, s.DB.Read, wsID, tpl.ID, validSeqs)
	if err != nil {
		return nil, model.Internal(err)
	}
	pendingMap, err := repo.PendingByNumbers(ctx, s.DB.Read, wsID, tpl.ID, validSeqs)
	if err != nil {
		return nil, model.Internal(err)
	}
	userMap, err := repo.UsersByUsernames(ctx, s.DB.Read, accts)
	if err != nil {
		return nil, model.Internal(err)
	}

	now := s.now(ctx)
	loc := s.Cfg.Location()
	passCount, warnCount, failCount := 0, 0, 0
	for i := range rows {
		rw := &rows[i]
		var errs, warns []string

		// 1. Sequence validation
		if !rw.SeqValid {
			if strings.TrimSpace(rawSeqs[i]) == "" {
				errs = append(errs, "序号不能为空（必填项）")
			} else {
				errs = append(errs, fmt.Sprintf("序号必须是 1–999999 之间的正整数，当前为「%s」", rawSeqs[i]))
			}
		} else {
			rendered := model.RenderBlocks(tpl.Blocks, rw.Seq, tpl.PadWidth)
			rw.DisplayRender = rendered
			if rw.Display != "" && rw.Display != rendered {
				errs = append(errs, fmt.Sprintf("完整文号与目标模板渲染结果不一致，正确应为「%s」", rendered))
			}
			if ex, exists := existingNums[rw.Seq]; exists {
				isPlaceholder := ex.Status == model.NumberAllocated && ex.ApplicationID == nil
				if isPlaceholder {
					// Un-issued gap placeholder: allowed to be claimed by historical import (补录).
					// Not counted as an existing occupied number.
				} else if ex.Status == model.NumberReserved {
					if p, ok := pendingMap[rw.Seq]; ok {
						errs = append(errs, fmt.Sprintf("序号正被 %s 申请占用（申请单 #%d）", p.ApplicantName, p.ID))
					} else {
						errs = append(errs, "序号正被 pending 申请占用")
					}
				} else {
					st := "已分配"
					if ex.Status == model.NumberAvailable {
						st = "回池可用号"
					}
					errs = append(errs, fmt.Sprintf("序号已被占用（当前状态：%s，不允许覆盖）", st))
				}
			}
			if dupIdxs, ok := seqGroups[rw.Seq]; ok && len(dupIdxs) > 1 {
				others := []string{}
				for _, idx := range dupIdxs {
					if idx != i {
						others = append(others, fmt.Sprint(rows[idx].Row))
					}
				}
				errs = append(errs, fmt.Sprintf("序号在文件内重复（第 %s 行）", strings.Join(others, "、")))
			}
		}

		// 3. Title
		if model.RuneLen(rw.Title) < 1 || model.RuneLen(rw.Title) > 200 {
			errs = append(errs, "发文标题必填，长度须为 1–200 字符")
		}
		// 4. Applicant name
		if model.RuneLen(rw.ApplicantName) < 1 || model.RuneLen(rw.ApplicantName) > 50 {
			errs = append(errs, "申请人名称必填，长度须为 1–50 字符")
		}
		// 5. Applicant account
		if rw.ApplicantAcct != "" {
			if u, ok := userMap[rw.ApplicantAcct]; ok {
				uid := u.ID
				rw.ApplicantID = &uid
			} else {
				errs = append(errs, "申请人账号不存在："+rw.ApplicantAcct)
			}
		}
		// 6 & 7. Times
		appliedUTC, _, errF := excel.ParseTimeValue(rw.AppliedRaw, now, loc)
		approvedUTC, approvedExplicit, errG := excel.ParseTimeValue(rw.ApprovedRaw, now, loc)
		if errF != nil {
			errs = append(errs, "申请时间格式不正确（支持 yyyy-MM-dd 或 yyyy-MM-dd HH:mm:ss）")
		} else {
			rw.AppliedTime = appliedUTC
			rw.AppliedAt = excel.FormatLocal(appliedUTC, loc)
		}
		if errG != nil {
			errs = append(errs, "批准时间格式不正确（支持 yyyy-MM-dd 或 yyyy-MM-dd HH:mm:ss）")
		} else {
			rw.ApprovedTime = approvedUTC
			rw.ApprovedAt = excel.FormatLocal(approvedUTC, loc)
		}
		if errF == nil && errG == nil && approvedExplicit && approvedUTC < appliedUTC {
			errs = append(errs, "批准时间不能早于申请时间（未填申请时间时默认取导入时刻，建议同时填写申请时间）")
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
		default:
			rw.Result = "pass"
			rw.Message = "—"
			passCount++
		}
	}

	// Estimate how many gap placeholders will be auto-filled below the resulting cursor (I3).
	curBefore, _ := repo.GetNextNumber(ctx, s.DB.Read, wsID, tpl.ID)
	targetNextPreview := curBefore
	for i := range rows {
		if rows[i].Result != "fail" && rows[i].SeqValid && rows[i].Seq+1 > targetNextPreview {
			targetNextPreview = rows[i].Seq + 1
		}
	}
	presentNums, err := repo.ExistingPoolNumbersUpTo(ctx, s.DB.Read, wsID, tpl.ID, targetNextPreview-1)
	if err != nil {
		return nil, model.Internal(err)
	}
	for i := range rows {
		if rows[i].Result != "fail" && rows[i].SeqValid && rows[i].Seq < targetNextPreview {
			presentNums[rows[i].Seq] = true
		}
	}
	var estPlaceholder int64
	for k := int64(1); k < targetNextPreview; k++ {
		if !presentNums[k] {
			estPlaceholder++
		}
	}

	tok, err := auth.GenerateToken()
	if err != nil {
		return nil, model.Internal(err)
	}
	report := &model.HistoryImportPreview{
		Token: tok, ExpiresAt: utcStr(now.Add(30 * time.Minute)),
		WorkspaceID: wsID, TemplateID: tpl.ID, TemplateName: tpl.Name,
		TotalRows: len(rows), PassCount: passCount, WarningCount: warnCount, FailCount: failCount,
		ValidCount: passCount + warnCount, SkippedExamples: skipped, Rows: rows,
		EstimatedPlaceholderCount: estPlaceholder,
	}
	s.previewMu.Lock()
	for k, v := range s.historyPreviews {
		if now.After(v.expiresAt) {
			delete(s.historyPreviews, k)
		}
	}
	s.historyPreviews[tok] = &historyPreviewCache{
		report: report, actorID: actor.ID, createdAt: now, expiresAt: now.Add(30 * time.Minute),
	}
	s.previewMu.Unlock()
	return report, nil
}

func (s *Service) HistoryImportPreviewXLSX(actor *model.User, access *model.WorkspaceAccess, token string) ([]byte, string, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, "", model.Forbidden("仅工作区管理员可下载报告")
	}
	s.previewMu.Lock()
	entry, ok := s.historyPreviews[token]
	now := time.Now()
	s.previewMu.Unlock()
	if !ok || now.After(entry.expiresAt) {
		return nil, "", model.BadRequest("预校验结果不存在或已过期，请重新上传")
	}
	if entry.actorID != actor.ID {
		return nil, "", model.Forbidden("不能使用其他操作员创建的预校验结果")
	}
	b, err := excel.BuildHistoryReportXLSX(entry.report)
	if err != nil {
		return nil, "", model.Internal(err)
	}
	return b, "历史文号预校验报告.xlsx", nil
}

func (s *Service) wsHistoryLock(wsID int64) *sync.Mutex {
	v, _ := s.historyLocks.LoadOrStore(wsID, &sync.Mutex{})
	return v.(*sync.Mutex)
}

func (s *Service) CommitHistoryImport(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, templateID int64, token string, allOrNothing bool) (*model.HistoryImportCommitResult, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可执行历史导入")
	}
	wsID := access.Workspace.ID

	// Application-level per-workspace import mutex (§3.6.4): second concurrent import gets 409.
	mu := s.wsHistoryLock(wsID)
	if !mu.TryLock() {
		return nil, model.Conflict("该工作区正在执行另一个历史导入任务，请稍后再试")
	}
	defer mu.Unlock()

	s.previewMu.Lock()
	entry, ok := s.historyPreviews[token]
	nowT := time.Now()
	s.previewMu.Unlock()
	if !ok || nowT.After(entry.expiresAt) {
		return nil, model.BadRequest("预校验结果不存在或已过期（有效期 30 分钟），请重新上传文件")
	}
	if entry.actorID != actor.ID {
		return nil, model.Forbidden("不能使用其他操作员创建的预校验结果")
	}
	if entry.report.WorkspaceID != wsID || entry.report.TemplateID != templateID {
		return nil, model.BadRequest("预校验结果与当前选择的工作区或模板不一致，请重新选择模板上传")
	}

	entry.mu.Lock()
	defer entry.mu.Unlock()
	if entry.commitResult != nil {
		cp := *entry.commitResult
		cp.Replayed = true
		return &cp, nil
	}

	var validRows []model.HistoryPreviewRow
	seqs := make([]int64, 0)
	for _, r := range entry.report.Rows {
		if r.Result != "fail" && r.SeqValid {
			validRows = append(validRows, r)
			seqs = append(seqs, r.Seq)
		}
	}

	start := time.Now()
	result := &model.HistoryImportCommitResult{
		TemplateID: templateID, Failures: []model.HistoryCommitFailure{}, FailedCount: entry.report.FailCount,
	}
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		tpl, err := repo.GetTemplateByID(tctx, q, wsID, templateID)
		if err != nil {
			return err
		}
		if tpl == nil {
			return model.NotFound("目标模板不存在")
		}
		if tpl.Status != model.TemplateActive {
			return model.Conflict("该模板已归档，请先取消归档后再导入（整单未导入）")
		}
		ws, err := repo.GetWorkspaceByID(tctx, q, wsID)
		if err != nil {
			return err
		}
		if ws == nil || ws.Status != model.WorkspaceActive {
			return model.Conflict("当前工作区不存在或已停用，整单未导入")
		}

		cursorBefore, err := repo.GetNextNumber(tctx, q, wsID, templateID)
		if err != nil {
			return err
		}
		result.CursorBefore = cursorBefore
		result.CursorAfter = cursorBefore

		existing, err := repo.ExistingNumbers(tctx, q, wsID, templateID, seqs)
		if err != nil {
			return err
		}

		nowStr := utcStr(s.now(tctx))
		maxSeq := int64(0)
		var failSummary []string
		seenInCommit := map[int64]bool{}
		for _, r := range validRows {
			ex, occupied := existing[r.Seq]
			isPlaceholder := occupied && ex.Status == model.NumberAllocated && ex.ApplicationID == nil
			if seenInCommit[r.Seq] || (occupied && !isPlaceholder) {
				reason := "序号已被占用（预校验后已被分配），已跳过"
				if ex.Status == model.NumberReserved {
					reason = "序号正被待审核申请占用，已跳过"
				}
				if allOrNothing {
					return model.Conflict(fmt.Sprintf("序号 %d 在导入前已被占用，开启「全部通过才导入」，整单已回滚", r.Seq))
				}
				result.Failures = append(result.Failures, model.HistoryCommitFailure{Row: r.Row, Seq: r.Seq, Reason: reason})
				if len(failSummary) < 50 {
					failSummary = append(failSummary, fmt.Sprintf("第%d行 序号%d：%s", r.Row, r.Seq, reason))
				}
				continue
			}
			seenInCommit[r.Seq] = true

			display := model.RenderBlocks(tpl.Blocks, r.Seq, tpl.PadWidth)
			appliedAt := r.AppliedTime
			if appliedAt == "" {
				appliedAt = nowStr
			}
			approvedAt := r.ApprovedTime
			if approvedAt == "" {
				approvedAt = appliedAt
			}
			var numRowID int64
			if isPlaceholder {
				// Upgrade the un-issued placeholder row in place to the real imported number.
				if err := repo.ClaimPlaceholderNumber(tctx, q, ex.ID, r.ApplicantID, appliedAt, approvedAt); err != nil {
					return err
				}
				numRowID = ex.ID
			} else {
				id, err := repo.InsertAllocatedNumber(tctx, q, wsID, tpl.ID, r.Seq, r.ApplicantID, appliedAt, approvedAt, nowStr)
				if err != nil {
					return err
				}
				numRowID = id
			}
			app := &model.Application{
				WorkspaceID: wsID, TemplateID: tpl.ID, Number: r.Seq,
				Title: r.Title, Remark: "", ApplicantID: r.ApplicantID, ApplicantName: r.ApplicantName,
				Display: display, BlocksSnapshot: model.EncodeBlocks(tpl.Blocks),
				Status: model.StatusApproved, ReviewedAt: &approvedAt,
				AppliedAt: appliedAt, IsImported: true, CreatedAt: nowStr, UpdatedAt: nowStr,
			}
			if _, err := repo.InsertApplication(tctx, q, app); err != nil {
				return err
			}
			if err := repo.LinkNumberApplication(tctx, q, numRowID, app.ID); err != nil {
				return err
			}
			existing[r.Seq] = repo.ExistingNumber{ID: numRowID, Status: model.NumberAllocated, ApplicationID: &app.ID}
			if r.Seq > maxSeq {
				maxSeq = r.Seq
			}
			result.ImportedCount++
		}

		newNext := cursorBefore
		if result.ImportedCount > 0 && maxSeq+1 > newNext {
			newNext = maxSeq + 1
		}
		// Ensure I3 completeness: every k in 1..newNext-1 has exactly one document_numbers row.
		// Missing historical slots are kept as allocated placeholders (application_id IS NULL)
		// so they are never re-issued online and never fabricate ledger applications.
		presentAll, err := repo.ExistingPoolNumbersUpTo(tctx, q, wsID, tpl.ID, newNext-1)
		if err != nil {
			return err
		}
		for k := int64(1); k < newNext; k++ {
			if !presentAll[k] {
				if _, err := repo.InsertPlaceholderNumber(tctx, q, wsID, tpl.ID, k, nowStr); err != nil {
					return err
				}
				result.PlaceholderCount++
			}
		}
		if newNext != cursorBefore || result.PlaceholderCount > 0 {
			if err := repo.UpdateSequenceCursor(tctx, q, wsID, tpl.ID, newNext); err != nil {
				return err
			}
		}
		result.CursorAfter = newNext
		result.SkippedCount = len(result.Failures)
		result.ElapsedMs = time.Since(start).Milliseconds()

		aid := actor.ID
		wid := wsID
		tid := tpl.ID
		return s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.NumberImportHistory, TargetType: "template", TargetID: &tid,
			Detail: map[string]any{
				"templateId": tpl.ID, "templateName": tpl.Name,
				"importedCount": result.ImportedCount, "commitSkippedCount": result.SkippedCount,
				"previewFailedCount": entry.report.FailCount, "cursorBefore": result.CursorBefore, "cursorAfter": result.CursorAfter,
				"placeholderCount": result.PlaceholderCount,
				"allOrNothing":     allOrNothing, "failuresSummary": failSummary,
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
