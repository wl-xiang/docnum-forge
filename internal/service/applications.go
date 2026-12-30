package service

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

type ApplyInput struct {
	TemplateID int64  `json:"templateId"`
	Title      string `json:"title"`
	Remark     string `json:"remark"`
}

// Apply allocates a document number atomically. It is safe for concurrent calls:
//   - L1: single write connection pool (SetMaxOpenConns(1)) + BEGIN IMMEDIATE
//   - L3: UNIQUE(workspace_id, template_id, number) and UNIQUE partial index on idempotency_key
//   - All pool, application, and audit writes happen in ONE transaction.
func (s *Service) Apply(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, in ApplyInput, idemKey string) (*model.Application, *model.AppError) {
	if access == nil {
		return nil, model.Forbidden("无权访问该工作区")
	}
	if actor == nil || !actor.IsActive {
		return nil, model.Unauthorized("账号不可用")
	}
	idemKey = trimSpace(idemKey)
	if idemKey == "" {
		return nil, model.BadRequest("缺少 Idempotency-Key 请求头")
	}
	if model.RuneLen(idemKey) > 128 {
		return nil, model.BadRequest("Idempotency-Key 长度不能超过 128")
	}
	title := trimSpace(in.Title)
	remark := trimSpace(in.Remark)
	if model.RuneLen(title) < 1 || model.RuneLen(title) > 200 {
		return nil, model.BadRequest("发文标题须为 1–200 个字符")
	}
	if model.RuneLen(remark) > 500 {
		return nil, model.BadRequest("备注不能超过 500 个字符")
	}
	wsID := access.Workspace.ID

	var result *model.Application
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		// (1) Idempotency check FIRST, inside the write transaction.
		existing, err := repo.GetApplicationByIdem(tctx, q, wsID, idemKey)
		if err != nil {
			return err
		}
		if existing != nil {
			existing.Replayed = true
			result = existing
			return nil
		}

		// Validate workspace and template state only for genuinely new requests.
		ws, err := repo.GetWorkspaceByID(tctx, q, wsID)
		if err != nil {
			return err
		}
		if ws == nil {
			return model.NotFound("工作区不存在")
		}
		if ws.Status != model.WorkspaceActive {
			return model.Conflict("工作区已停用，不可新建申请")
		}
		tpl, err := repo.GetTemplateByID(tctx, q, wsID, in.TemplateID)
		if err != nil {
			return err
		}
		if tpl == nil {
			return model.NotFound("所选模板不存在")
		}
		if tpl.Status != model.TemplateActive {
			return model.Conflict("模板已归档，不可申请文号")
		}

		nowT := s.now(tctx)
		now := utcStr(nowT)
		uid := actor.ID

		// (2) Minimum available (returned-to-pool) number first; else new cursor number.
		numRowID, numVal, isNew, err := occupyNumberTx(tctx, q, tpl, uid, now)
		if err != nil {
			return err
		}

		app := &model.Application{
			WorkspaceID: wsID, TemplateID: tpl.ID, Template: model.TemplateRef{ID: tpl.ID, Name: tpl.Name},
			Number: numVal, Title: title, Remark: remark,
			ApplicantID: &uid, ApplicantName: actor.DisplayName,
			Display: model.RenderBlocks(tpl.Blocks, numVal, tpl.PadWidth), BlocksSnapshot: model.EncodeBlocks(tpl.Blocks),
			Status: model.StatusPending, AppliedAt: now, CreatedAt: now, UpdatedAt: now, IdempotencyKey: idemKey,
		}
		if _, err := repo.InsertApplication(tctx, q, app); err != nil {
			return err
		}
		if err := repo.LinkNumberApplication(tctx, q, numRowID, app.ID); err != nil {
			return err
		}
		aid := actor.ID
		appID := app.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wsID, ActorID: &aid, Action: audit.AppCreate, TargetType: "application", TargetID: &appID,
			Detail: map[string]any{
				"applicationId": app.ID, "templateId": tpl.ID, "number": numVal,
				"display": app.Display, "title": app.Title, "idempotencyKey": idemKey, "fromPool": !isNew,
			},
		}); err != nil {
			return err
		}
		result = app
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return result, nil
}

// occupyNumberTx reserves a number for a pending application inside the current transaction.
// Returns (documentNumberRowID, number, isNewNumber, error).
func occupyNumberTx(ctx context.Context, q db.Querier, tpl *model.Template, userID int64, now string) (int64, int64, bool, error) {
	wsID, tplID := tpl.WorkspaceID, tpl.ID
	numRowID, numVal, err := repo.FindMinAvailableNumber(ctx, q, wsID, tplID)
	if err == nil {
		ok, err := repo.ReserveAvailableNumber(ctx, q, numRowID, userID, now)
		if err != nil {
			return 0, 0, false, err
		}
		if !ok {
			return 0, 0, false, model.Conflict("号池可用号并发冲突，请重试")
		}
		return numRowID, numVal, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, 0, false, err
	}
	// No available pool number: issue a new number from monotonic cursor.
	next, err := repo.NextNewNumber(ctx, q, wsID, tplID)
	if err != nil {
		return 0, 0, false, err
	}
	if tpl.MaxNumber > 0 && next > tpl.MaxNumber {
		// Returning error rolls back the cursor increment as well (I5 monotonicity preserved).
		return 0, 0, false, model.Conflict(fmt.Sprintf("该模板号段已达上限（%d），无法继续发放新号", tpl.MaxNumber))
	}
	id, err := repo.InsertReservedNumber(ctx, q, wsID, tplID, next, userID, now)
	if err != nil {
		return 0, 0, false, err
	}
	return id, next, true, nil
}

func (s *Service) GetApplication(ctx context.Context, u *model.User, access *model.WorkspaceAccess, appID int64) (*model.Application, *model.AppError) {
	app, err := repo.GetApplicationByID(ctx, s.DB.Read, access.Workspace.ID, appID)
	if err != nil {
		return nil, model.Internal(err)
	}
	if app == nil {
		return nil, model.NotFound("申请记录不存在")
	}
	if !access.IsAdmin {
		if app.ApplicantID == nil || *app.ApplicantID != u.ID {
			// Do not reveal existence of others' applications (§2.3).
			return nil, model.NotFound("申请记录不存在")
		}
	}
	return app, nil
}

type AppListQuery struct {
	TemplateID  int64
	TemplateIDs []int64
	Status      string
	Statuses    []string
	ApplicantID *int64
	ApplicantKw string
	Keyword     string
	TitleExact  string
	From        string
	To          string
	IsImported  string // "", "0", "1"
	Page        int
	PageSize    int
}

func (s *Service) parseBound(raw string, endOfDay bool) (string, *model.AppError) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	loc := s.Cfg.Location()
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return utcStr(t), nil
	}
	if t, err := time.ParseInLocation("2006-01-02", raw, loc); err == nil {
		if endOfDay {
			t = t.Add(24*time.Hour - time.Second)
		}
		return utcStr(t), nil
	}
	if t, err := time.ParseInLocation("2006-01-02 15:04:05", raw, loc); err == nil {
		return utcStr(t), nil
	}
	return "", model.BadRequest("时间筛选格式不正确，请使用 yyyy-MM-dd 或 yyyy-MM-dd HH:mm:ss")
}

func (s *Service) buildAppFilter(access *model.WorkspaceAccess, u *model.User, query AppListQuery) (repo.AppFilter, *model.AppError) {
	f := repo.AppFilter{
		WorkspaceID: access.Workspace.ID, ApplicantID: query.ApplicantID,
		ApplicantKw: query.ApplicantKw, Keyword: query.Keyword, TitleExact: query.TitleExact,
		Page: query.Page, PageSize: query.PageSize,
	}
	if len(query.TemplateIDs) > 0 {
		f.TemplateIDs = append([]int64{}, query.TemplateIDs...)
	} else if query.TemplateID > 0 {
		f.TemplateIDs = []int64{query.TemplateID}
	}
	if query.Status != "" && query.Status != "all" {
		if !model.ValidStatus(query.Status) {
			return f, model.BadRequest("状态筛选值不合法")
		}
		f.Statuses = []string{query.Status}
	}
	for _, st := range query.Statuses {
		if !model.ValidStatus(st) {
			return f, model.BadRequest("状态筛选值不合法：" + st)
		}
	}
	if len(query.Statuses) > 0 {
		f.Statuses = query.Statuses
	}
	if query.IsImported == "0" || query.IsImported == "1" {
		v := query.IsImported == "1"
		f.IsImported = &v
	}
	if !access.IsAdmin {
		// Members only ever see their own applications (§2.3).
		uid := u.ID
		f.ApplicantID = &uid
	}
	fromUTC, ae := s.parseBound(query.From, false)
	if ae != nil {
		return f, ae
	}
	toUTC, ae := s.parseBound(query.To, true)
	if ae != nil {
		return f, ae
	}
	f.From, f.To = fromUTC, toUTC
	return f, nil
}

func (s *Service) ListApplications(ctx context.Context, u *model.User, access *model.WorkspaceAccess, query AppListQuery) (*model.Page[model.Application], *model.AppError) {
	f, ae := s.buildAppFilter(access, u, query)
	if ae != nil {
		return nil, ae
	}
	items, total, err := repo.ListApplications(ctx, s.DB.Read, f)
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
	return &model.Page[model.Application]{Items: items, Total: total, Page: p, PageSize: ps}, nil
}

type UpdateApplicationInput struct {
	Title       *string `json:"title"`
	Remark      *string `json:"remark"`
	ApplicantID *int64  `json:"applicantId"`
}

func (s *Service) UpdateApplication(ctx context.Context, u *model.User, access *model.WorkspaceAccess, appID int64, in UpdateApplicationInput) (*model.Application, *model.AppError) {
	var updated *model.Application
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		app, err := repo.GetApplicationByID(tctx, q, access.Workspace.ID, appID)
		if err != nil {
			return err
		}
		if app == nil {
			return model.NotFound("申请记录不存在")
		}
		isOwner := app.ApplicantID != nil && *app.ApplicantID == u.ID
		if !access.IsAdmin {
			if !isOwner {
				return model.NotFound("申请记录不存在")
			}
			if app.Status != model.StatusPending {
				return model.Conflict("仅待审核状态的申请可编辑")
			}
		}
		if in.ApplicantID != nil && !u.IsSuperAdmin {
			return model.Forbidden("仅超级管理员可改绑申请人")
		}
		before := map[string]any{"title": app.Title, "remark": app.Remark, "applicantId": app.ApplicantID, "applicantName": app.ApplicantName}
		if in.Title != nil {
			t := trimSpace(*in.Title)
			if model.RuneLen(t) < 1 || model.RuneLen(t) > 200 {
				return model.BadRequest("发文标题须为 1–200 个字符")
			}
			app.Title = t
		}
		if in.Remark != nil {
			r := trimSpace(*in.Remark)
			if model.RuneLen(r) > 500 {
				return model.BadRequest("备注不能超过 500 个字符")
			}
			app.Remark = r
		}
		if in.ApplicantID != nil {
			target, err := repo.GetUserByID(tctx, q, *in.ApplicantID)
			if err != nil {
				return err
			}
			if target == nil {
				return model.BadRequest("改绑的目标申请人不存在")
			}
			tid := target.ID
			app.ApplicantID = &tid
			app.ApplicantName = target.DisplayName
		}
		app.UpdatedAt = utcStr(s.now(tctx))
		if err := repo.UpdateApplicationContent(tctx, q, app); err != nil {
			return err
		}
		aid := u.ID
		wid := access.Workspace.ID
		tid := app.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.AppUpdate, TargetType: "application", TargetID: &tid,
			Detail: map[string]any{
				"applicationId": app.ID, "before": before,
				"after": map[string]any{"title": app.Title, "remark": app.Remark, "applicantId": app.ApplicantID, "applicantName": app.ApplicantName},
			},
		}); err != nil {
			return err
		}
		updated = app
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return updated, nil
}

func (s *Service) CancelApplication(ctx context.Context, u *model.User, access *model.WorkspaceAccess, appID int64) (*model.Application, *model.AppError) {
	var out *model.Application
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		app, err := repo.GetApplicationByID(tctx, q, access.Workspace.ID, appID)
		if err != nil {
			return err
		}
		isOwner := app != nil && app.ApplicantID != nil && *app.ApplicantID == u.ID
		if app == nil || (!isOwner && !access.IsAdmin) {
			return model.NotFound("申请记录不存在")
		}
		if app.Status != model.StatusPending {
			return model.Conflict("该申请已被处理")
		}
		now := utcStr(s.now(tctx))
		ok, err := repo.CancelApplicationStatus(tctx, q, appID, app.WorkspaceID, now)
		if err != nil {
			return err
		}
		if !ok {
			return model.Conflict("该申请已被处理")
		}
		ok, err = repo.ReleaseNumber(tctx, q, app.WorkspaceID, app.TemplateID, app.Number, model.NumberReserved)
		if err != nil {
			return err
		}
		if !ok {
			// Rollback so application status and pool state never diverge (§4.7).
			return errors.New("号池状态不一致：撤销回池失败")
		}
		aid := u.ID
		wid := app.WorkspaceID
		tid := app.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.AppCancel, TargetType: "application", TargetID: &tid,
			Detail: map[string]any{"applicationId": app.ID, "number": app.Number, "display": app.Display, "byAdmin": access.IsAdmin && !isOwner},
		}); err != nil {
			return err
		}
		app.Status = model.StatusCancelled
		app.UpdatedAt = now
		out = app
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return out, nil
}

type ReviewInput struct {
	Comment string `json:"comment"`
	Reason  string `json:"reason"`
}

func (s *Service) ApproveApplication(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, appID int64, comment string) (*model.Application, *model.AppError) {
	return s.reviewOne(ctx, actor, access, appID, true, comment)
}

func (s *Service) RejectApplication(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, appID int64, comment string) (*model.Application, *model.AppError) {
	return s.reviewOne(ctx, actor, access, appID, false, comment)
}

func (s *Service) reviewOne(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, appID int64, approve bool, comment string) (*model.Application, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员或超级管理员可审核")
	}
	comment = trimSpace(comment)
	if !approve && (model.RuneLen(comment) < 1 || model.RuneLen(comment) > 200) {
		return nil, model.BadRequest("审核驳回时必须填写审核意见（1–200 字符）")
	}
	if approve && model.RuneLen(comment) > 200 {
		return nil, model.BadRequest("审核意见不能超过 200 字符")
	}
	var out *model.Application
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		app, err := repo.GetApplicationByID(tctx, q, access.Workspace.ID, appID)
		if err != nil {
			return err
		}
		if app == nil {
			return model.NotFound("申请记录不存在")
		}
		now := utcStr(s.now(tctx))
		aid := actor.ID
		wid := app.WorkspaceID
		var ok bool
		if approve {
			ok, err = repo.TransitionPendingStatus(tctx, q, app.ID, wid, model.StatusApproved, comment, &aid, now, now)
		} else {
			ok, err = repo.TransitionPendingStatus(tctx, q, app.ID, wid, model.StatusRejected, comment, &aid, now, now)
		}
		if err != nil {
			return err
		}
		if !ok {
			return model.Conflict("该申请已被处理")
		}
		if approve {
			ok, err = repo.MarkNumberAllocated(tctx, q, wid, app.TemplateID, app.Number, now)
		} else {
			ok, err = repo.ReleaseNumber(tctx, q, wid, app.TemplateID, app.Number, model.NumberReserved)
		}
		if err != nil {
			return err
		}
		if !ok {
			return errors.New("号池状态与申请状态不一致，审核已回滚")
		}
		selfReview := app.ApplicantID != nil && *app.ApplicantID == actor.ID
		act := audit.AppApprove
		newStatus := model.StatusApproved
		if !approve {
			act = audit.AppReject
			newStatus = model.StatusRejected
		}
		tid := app.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: act, TargetType: "application", TargetID: &tid,
			Detail: map[string]any{
				"applicationId": app.ID, "number": app.Number, "comment": comment, "self_review": selfReview,
			},
		}); err != nil {
			return err
		}
		app.Status = newStatus
		app.ReviewComment = comment
		app.ReviewedBy = &aid
		app.ReviewedAt = &now
		app.ReviewerName = actor.DisplayName
		app.UpdatedAt = now
		out = app
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return out, nil
}

func (s *Service) VoidApplication(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, appID int64, reason string) (*model.Application, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可作废已批准文号")
	}
	reason = trimSpace(reason)
	if model.RuneLen(reason) < 1 || model.RuneLen(reason) > 200 {
		return nil, model.BadRequest("作废理由必填，长度为 1–200 个字符")
	}
	var out *model.Application
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		app, err := repo.GetApplicationByID(tctx, q, access.Workspace.ID, appID)
		if err != nil {
			return err
		}
		if app == nil {
			return model.NotFound("申请记录不存在")
		}
		if app.Status != model.StatusApproved {
			return model.Conflict("仅已审核通过的文号可作废")
		}
		now := utcStr(s.now(tctx))
		ok, err := repo.VoidApprovedStatus(tctx, q, app.ID, app.WorkspaceID, reason, now)
		if err != nil {
			return err
		}
		if !ok {
			return model.Conflict("该申请已被处理")
		}
		ok, err = repo.ReleaseNumber(tctx, q, app.WorkspaceID, app.TemplateID, app.Number, model.NumberAllocated)
		if err != nil {
			return err
		}
		if !ok {
			return errors.New("号池状态不一致，作废已回滚")
		}
		aid := actor.ID
		wid := app.WorkspaceID
		tid := app.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.AppVoid, TargetType: "application", TargetID: &tid,
			Detail: map[string]any{"applicationId": app.ID, "number": app.Number, "display": app.Display, "reason": reason},
		}); err != nil {
			return err
		}
		app.Status = model.StatusVoided
		app.VoidReason = reason
		app.UpdatedAt = now
		out = app
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return out, nil
}

type BatchReviewInput struct {
	IDs     []int64 `json:"ids"`
	Action  string  `json:"action"` // approve | reject
	Comment string  `json:"comment"`
}

type BatchReviewItemResult struct {
	ID      int64  `json:"id"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
	Number  int64  `json:"number,omitempty"`
}

type BatchReviewResult struct {
	Succeeded int64                   `json:"succeeded"`
	Failed    int64                   `json:"failed"`
	Results   []BatchReviewItemResult `json:"results"`
}

func (s *Service) BatchReview(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, in BatchReviewInput) (*BatchReviewResult, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可批量审核")
	}
	if in.Action != "approve" && in.Action != "reject" {
		return nil, model.BadRequest("批量审核动作只能是 approve 或 reject")
	}
	if len(in.IDs) == 0 {
		return nil, model.BadRequest("请至少选择一条申请")
	}
	if len(in.IDs) > 200 {
		return nil, model.BadRequest("单次批量审核最多 200 条")
	}
	comment := trimSpace(in.Comment)
	if in.Action == "reject" && (model.RuneLen(comment) < 1 || model.RuneLen(comment) > 200) {
		return nil, model.BadRequest("批量驳回必须填写审核意见（1–200 字符）")
	}
	if model.RuneLen(comment) > 200 {
		return nil, model.BadRequest("审核意见不能超过 200 字符")
	}
	res := &BatchReviewResult{Results: []BatchReviewItemResult{}}
	seen := map[int64]bool{}
	for _, id := range in.IDs {
		if id <= 0 || seen[id] {
			continue
		}
		seen[id] = true
		// Each item runs in its own independent transaction (§3.7.5).
		var app *model.Application
		var ae *model.AppError
		if in.Action == "approve" {
			app, ae = s.ApproveApplication(ctx, actor, access, id, comment)
		} else {
			app, ae = s.RejectApplication(ctx, actor, access, id, comment)
		}
		if ae != nil {
			res.Failed++
			res.Results = append(res.Results, BatchReviewItemResult{ID: id, OK: false, Message: ae.Message})
		} else {
			res.Succeeded++
			res.Results = append(res.Results, BatchReviewItemResult{ID: id, OK: true, Message: "处理成功", Number: app.Number})
		}
	}
	return res, nil
}

func (s *Service) PoolStats(ctx context.Context, access *model.WorkspaceAccess, templateID int64) (*model.PoolStat, []model.PoolStat, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, nil, model.Forbidden("仅工作区管理员可查看号池看板")
	}
	if templateID > 0 {
		tpl, err := repo.GetTemplateByID(ctx, s.DB.Read, access.Workspace.ID, templateID)
		if err != nil {
			return nil, nil, model.Internal(err)
		}
		if tpl == nil {
			return nil, nil, model.NotFound("模板不存在")
		}
		st, err := repo.PoolStats(ctx, s.DB.Read, tpl)
		if err != nil {
			return nil, nil, model.Internal(err)
		}
		return st, nil, nil
	}
	tpls, err := repo.ListTemplates(ctx, s.DB.Read, access.Workspace.ID, "all")
	if err != nil {
		return nil, nil, model.Internal(err)
	}
	stats := []model.PoolStat{}
	for i := range tpls {
		st, err := repo.PoolStats(ctx, s.DB.Read, &tpls[i])
		if err != nil {
			return nil, nil, model.Internal(err)
		}
		stats = append(stats, *st)
	}
	return nil, stats, nil
}
