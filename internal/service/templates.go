package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

type TemplateInput struct {
	Name      string        `json:"name"`
	Blocks    []model.Block `json:"blocks"`
	PadWidth  int           `json:"padWidth"`
	MaxNumber int64         `json:"maxNumber"`
}

type TemplateWithMeta struct {
	*model.Template
	HighlightYear bool `json:"highlightYear"`
}

func validateTemplateInput(in *TemplateInput) []string {
	in.Name = trimSpace(in.Name)
	var errs []string
	if model.RuneLen(in.Name) < 1 || model.RuneLen(in.Name) > 50 {
		errs = append(errs, "模板名称须为 1–50 个字符。")
	}
	if in.PadWidth < 0 || in.PadWidth > 20 {
		errs = append(errs, "序号补零宽度 padWidth 须在 0–20 之间（0 表示不补零）。")
	}
	if in.MaxNumber < 0 {
		errs = append(errs, "号段上限 maxNumber 不能为负数（0 表示不限）。")
	}
	// Strip non-canonical value from number blocks to avoid ambiguity.
	clean := make([]model.Block, len(in.Blocks))
	copy(clean, in.Blocks)
	for i := range clean {
		if clean[i].Type == "number" {
			clean[i].Value = ""
		}
	}
	in.Blocks = clean
	errs = append(errs, model.ValidateBlocks(in.Blocks)...)
	return errs
}

func (s *Service) ListTemplates(ctx context.Context, wsID int64, status string) ([]model.Template, *model.AppError) {
	if status == "" {
		status = "all"
	}
	if status != "active" && status != "archived" && status != "all" {
		return nil, model.BadRequest("status 参数只能是 active、archived 或 all")
	}
	items, err := repo.ListTemplates(ctx, s.DB.Read, wsID, status)
	if err != nil {
		return nil, model.Internal(err)
	}
	return items, nil
}

func (s *Service) CreateTemplate(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, in TemplateInput) (*model.Template, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可创建模板")
	}
	if errs := validateTemplateInput(&in); len(errs) > 0 {
		return nil, model.BadRequest(strings.Join(errs, " "))
	}
	var created *model.Template
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		exist, err := repo.GetTemplateByName(tctx, q, access.Workspace.ID, in.Name)
		if err != nil {
			return err
		}
		if exist != nil {
			return model.Conflict("同一工作区内模板名称「" + in.Name + "」已存在")
		}
		now := utcStr(s.now(tctx))
		t := &model.Template{
			WorkspaceID: access.Workspace.ID, Name: in.Name, Blocks: in.Blocks, BlocksJSON: model.EncodeBlocks(in.Blocks),
			Sample: model.RenderBlocks(in.Blocks, 34, in.PadWidth), PadWidth: in.PadWidth, MaxNumber: in.MaxNumber,
			Status: model.TemplateActive, CreatedBy: actor.ID, CreatedAt: now, UpdatedAt: now,
		}
		if _, err := repo.InsertTemplate(tctx, q, t); err != nil {
			return err
		}
		aid := actor.ID
		wid := t.WorkspaceID
		tid := t.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.TemplateCreate, TargetType: "template", TargetID: &tid,
			Detail: map[string]any{"name": t.Name, "blocks": t.Blocks, "padWidth": t.PadWidth, "maxNumber": t.MaxNumber},
		}); err != nil {
			return err
		}
		created = t
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return created, nil
}

func (s *Service) UpdateTemplate(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, tplID int64, in TemplateInput) (*model.Template, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可编辑模板")
	}
	if errs := validateTemplateInput(&in); len(errs) > 0 {
		return nil, model.BadRequest(strings.Join(errs, " "))
	}
	var updated *model.Template
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cur, err := repo.GetTemplateByID(tctx, q, access.Workspace.ID, tplID)
		if err != nil {
			return err
		}
		if cur == nil {
			return model.NotFound("模板不存在")
		}
		if cur.Status == model.TemplateArchived {
			return model.Conflict("模板已归档，不允许编辑；如需修改请先取消归档")
		}
		exist, err := repo.GetTemplateByName(tctx, q, cur.WorkspaceID, in.Name)
		if err != nil {
			return err
		}
		if exist != nil && exist.ID != cur.ID {
			return model.Conflict("同一工作区内模板名称「" + in.Name + "」已存在")
		}
		before := map[string]any{"name": cur.Name, "blocks": cur.Blocks, "padWidth": cur.PadWidth, "maxNumber": cur.MaxNumber}
		cur.Name = in.Name
		cur.Blocks = in.Blocks
		cur.BlocksJSON = model.EncodeBlocks(in.Blocks)
		cur.PadWidth = in.PadWidth
		cur.MaxNumber = in.MaxNumber
		cur.Sample = model.RenderBlocks(in.Blocks, 34, in.PadWidth)
		cur.UpdatedAt = utcStr(s.now(tctx))
		if err := repo.UpdateTemplate(tctx, q, cur); err != nil {
			return err
		}
		aid := actor.ID
		wid := cur.WorkspaceID
		tid := cur.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.TemplateUpdate, TargetType: "template", TargetID: &tid,
			Detail: map[string]any{"before": before, "after": map[string]any{"name": cur.Name, "blocks": cur.Blocks, "padWidth": cur.PadWidth, "maxNumber": cur.MaxNumber}},
		}); err != nil {
			return err
		}
		updated = cur
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return updated, nil
}

func (s *Service) ArchiveTemplate(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, tplID int64) (*model.Template, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可归档模板")
	}
	var out *model.Template
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cur, err := repo.GetTemplateByID(tctx, q, access.Workspace.ID, tplID)
		if err != nil {
			return err
		}
		if cur == nil {
			return model.NotFound("模板不存在")
		}
		if cur.Status == model.TemplateArchived {
			out = cur
			return nil
		}
		n, err := repo.CountPendingByTemplate(tctx, q, cur.WorkspaceID, cur.ID)
		if err != nil {
			return err
		}
		if n > 0 {
			return model.Conflict(fmt.Sprintf("该模板还有 %d 条待审核申请，请先处理完毕", n))
		}
		if err := repo.SetTemplateStatus(tctx, q, cur.WorkspaceID, cur.ID, model.TemplateArchived, utcStr(s.now(tctx))); err != nil {
			return err
		}
		cur.Status = model.TemplateArchived
		aid := actor.ID
		wid := cur.WorkspaceID
		tid := cur.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.TemplateArchive, TargetType: "template", TargetID: &tid,
			Detail: map[string]any{"templateId": cur.ID, "name": cur.Name},
		}); err != nil {
			return err
		}
		out = cur
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return out, nil
}

func (s *Service) UnarchiveTemplate(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, tplID int64) (*model.Template, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可操作模板")
	}
	var out *model.Template
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cur, err := repo.GetTemplateByID(tctx, q, access.Workspace.ID, tplID)
		if err != nil {
			return err
		}
		if cur == nil {
			return model.NotFound("模板不存在")
		}
		if cur.Status == model.TemplateActive {
			out = cur
			return nil
		}
		if err := repo.SetTemplateStatus(tctx, q, cur.WorkspaceID, cur.ID, model.TemplateActive, utcStr(s.now(tctx))); err != nil {
			return err
		}
		cur.Status = model.TemplateActive
		aid := actor.ID
		wid := cur.WorkspaceID
		tid := cur.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.TemplateUnarchive, TargetType: "template", TargetID: &tid,
			Detail: map[string]any{"templateId": cur.ID, "name": cur.Name},
		}); err != nil {
			return err
		}
		out = cur
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return out, nil
}

func (s *Service) CloneTemplate(ctx context.Context, actor *model.User, access *model.WorkspaceAccess, tplID int64, nameInput string) (*TemplateWithMeta, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可复制模板")
	}
	var out *model.Template
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		src, err := repo.GetTemplateByID(tctx, q, access.Workspace.ID, tplID)
		if err != nil {
			return err
		}
		if src == nil {
			return model.NotFound("源模板不存在")
		}
		names, err := repo.ListTemplateNames(tctx, q, src.WorkspaceID)
		if err != nil {
			return err
		}
		name := trimSpace(nameInput)
		if name == "" {
			base := src.Name + "副本"
			name = base
			for i := 2; names[name] || model.RuneLen(name) > 50; i++ {
				if model.RuneLen(base) > 50 {
					r := []rune(base)
					base = string(r[:46])
				}
				name = fmt.Sprintf("%s%d", base, i)
			}
		} else {
			if model.RuneLen(name) > 50 {
				return model.BadRequest("模板名称须为 1–50 个字符")
			}
			if names[name] {
				return model.Conflict("同一工作区内模板名称「" + name + "」已存在")
			}
		}
		blocks := make([]model.Block, len(src.Blocks))
		copy(blocks, src.Blocks)
		now := utcStr(s.now(tctx))
		t := &model.Template{
			WorkspaceID: src.WorkspaceID, Name: name, Blocks: blocks, BlocksJSON: model.EncodeBlocks(blocks),
			Sample: src.Sample, PadWidth: src.PadWidth, MaxNumber: src.MaxNumber,
			Status: model.TemplateActive, CreatedBy: actor.ID, CreatedAt: now, UpdatedAt: now,
		}
		if _, err := repo.InsertTemplate(tctx, q, t); err != nil {
			return err
		}
		aid := actor.ID
		wid := t.WorkspaceID
		tid := t.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.TemplateClone, TargetType: "template", TargetID: &tid,
			Detail: map[string]any{"sourceTemplateId": src.ID, "sourceName": src.Name, "newTemplateId": t.ID, "newName": t.Name},
		}); err != nil {
			return err
		}
		out = t
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return &TemplateWithMeta{Template: out, HighlightYear: true}, nil
}

func (s *Service) PreviewTemplate(blocks []model.Block, padWidth int, sampleNumber int64) (map[string]any, *model.AppError) {
	if padWidth < 0 || padWidth > 20 {
		return nil, model.BadRequest("补零宽度须在 0–20 之间")
	}
	errs := model.ValidateBlocks(blocks)
	numPos := 0
	numberCount := 0
	for i, b := range blocks {
		if b.Type == "number" {
			numberCount++
			numPos = i + 1
		}
	}
	if sampleNumber <= 0 {
		sampleNumber = 34
	}
	return map[string]any{
		"valid":          len(errs) == 0,
		"errors":         errs,
		"render":         model.RenderBlocks(blocks, sampleNumber, padWidth),
		"questionMark":   model.RenderPreviewString(blocks, "?"),
		"numberPosition": numPos,
		"numberCount":    numberCount,
		"sampleNumber":   sampleNumber,
	}, nil
}
