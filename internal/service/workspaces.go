package service

import (
	"context"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

func (s *Service) ResolveWorkspaceAccess(ctx context.Context, u *model.User, wsID int64) (*model.WorkspaceAccess, *model.AppError) {
	if wsID <= 0 {
		return nil, model.BadRequest("工作区 ID 无效")
	}
	ws, err := repo.GetWorkspaceByID(ctx, s.DB.Read, wsID)
	if err != nil {
		return nil, model.Internal(err)
	}
	if ws == nil {
		if u.IsSuperAdmin {
			return nil, model.NotFound("工作区不存在")
		}
		return nil, model.Forbidden("无权访问该工作区")
	}
	if u.IsSuperAdmin {
		return &model.WorkspaceAccess{Workspace: *ws, Role: model.RoleSuperAdmin, IsAdmin: true}, nil
	}
	role, err := repo.GetMemberRole(ctx, s.DB.Read, wsID, u.ID)
	if err != nil {
		return nil, model.Internal(err)
	}
	if role == "" {
		return nil, model.Forbidden("无权访问该工作区")
	}
	return &model.WorkspaceAccess{Workspace: *ws, Role: role, IsAdmin: role == model.RoleWorkspaceAdmin}, nil
}

func (s *Service) ListWorkspaces(ctx context.Context, u *model.User) ([]model.Workspace, *model.AppError) {
	ws, err := repo.ListWorkspaces(ctx, s.DB.Read, u.ID, u.IsSuperAdmin)
	if err != nil {
		return nil, model.Internal(err)
	}
	if ws == nil {
		ws = []model.Workspace{}
	}
	return ws, nil
}

type WorkspaceInput struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	Status      *string `json:"status"`
}

func (s *Service) CreateWorkspace(ctx context.Context, actor *model.User, in WorkspaceInput) (*model.Workspace, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可创建工作区")
	}
	name := ""
	if in.Name != nil {
		name = trimSpace(*in.Name)
	}
	if model.RuneLen(name) < 2 || model.RuneLen(name) > 50 {
		return nil, model.BadRequest("工作区名称须为 2–50 个字符")
	}
	desc := ""
	if in.Description != nil {
		desc = trimSpace(*in.Description)
	}
	if model.RuneLen(desc) > 500 {
		return nil, model.BadRequest("工作区描述不能超过 500 个字符")
	}
	var created *model.Workspace
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		exist, err := repo.GetWorkspaceByName(tctx, q, name)
		if err != nil {
			return err
		}
		if exist != nil {
			return model.Conflict("工作区名称「" + name + "」已存在")
		}
		now := utcStr(s.now(tctx))
		w := &model.Workspace{Name: name, Description: desc, Status: model.WorkspaceActive, CreatedAt: now, UpdatedAt: now}
		if _, err := repo.InsertWorkspace(tctx, q, w); err != nil {
			return err
		}
		aid := actor.ID
		tid := w.ID
		wid := w.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.WorkspaceCreate, TargetType: "workspace", TargetID: &tid,
			Detail: map[string]any{"name": w.Name, "description": w.Description},
		}); err != nil {
			return err
		}
		created = w
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return created, nil
}

func (s *Service) UpdateWorkspace(ctx context.Context, actor *model.User, wsID int64, in WorkspaceInput) (*model.Workspace, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可修改工作区")
	}
	var updated *model.Workspace
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cur, err := repo.GetWorkspaceByID(tctx, q, wsID)
		if err != nil {
			return err
		}
		if cur == nil {
			return model.NotFound("工作区不存在")
		}
		before := map[string]any{"name": cur.Name, "description": cur.Description, "status": cur.Status}
		if in.Name != nil {
			n := trimSpace(*in.Name)
			if model.RuneLen(n) < 2 || model.RuneLen(n) > 50 {
				return model.BadRequest("工作区名称须为 2–50 个字符")
			}
			exist, err := repo.GetWorkspaceByName(tctx, q, n)
			if err != nil {
				return err
			}
			if exist != nil && exist.ID != cur.ID {
				return model.Conflict("工作区名称「" + n + "」已存在")
			}
			cur.Name = n
		}
		if in.Description != nil {
			d := trimSpace(*in.Description)
			if model.RuneLen(d) > 500 {
				return model.BadRequest("工作区描述不能超过 500 个字符")
			}
			cur.Description = d
		}
		if in.Status != nil {
			if *in.Status != model.WorkspaceActive && *in.Status != model.WorkspaceDisabled {
				return model.BadRequest("工作区状态只能是 active 或 disabled")
			}
			cur.Status = *in.Status
		}
		cur.UpdatedAt = utcStr(s.now(tctx))
		if err := repo.UpdateWorkspace(tctx, q, cur); err != nil {
			return err
		}
		aid := actor.ID
		wid := cur.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.WorkspaceUpdate, TargetType: "workspace", TargetID: &wid,
			Detail: map[string]any{"before": before, "after": map[string]any{"name": cur.Name, "description": cur.Description, "status": cur.Status}},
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

func (s *Service) ListMembers(ctx context.Context, access *model.WorkspaceAccess) ([]model.Member, *model.AppError) {
	if access == nil || !access.IsAdmin {
		return nil, model.Forbidden("仅工作区管理员可查看成员列表")
	}
	items, err := repo.ListMembers(ctx, s.DB.Read, access.Workspace.ID)
	if err != nil {
		return nil, model.Internal(err)
	}
	return items, nil
}

type MemberInput struct {
	UserID int64  `json:"userId"`
	Role   string `json:"role"`
}

func (s *Service) AddMember(ctx context.Context, actor *model.User, wsID int64, in MemberInput) (*model.Member, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可分配工作区成员")
	}
	role := model.NormalizeMemberRole(in.Role)
	if role == "" {
		return nil, model.BadRequest("成员角色只能是 workspace_admin 或 member")
	}
	var added *model.Member
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		ws, err := repo.GetWorkspaceByID(tctx, q, wsID)
		if err != nil {
			return err
		}
		if ws == nil {
			return model.NotFound("工作区不存在")
		}
		u, err := repo.GetUserByID(tctx, q, in.UserID)
		if err != nil {
			return err
		}
		if u == nil {
			return model.BadRequest("目标用户不存在")
		}
		if !u.IsActive {
			return model.BadRequest("目标用户已停用，不能加入工作区")
		}
		curRole, err := repo.GetMemberRole(tctx, q, wsID, in.UserID)
		if err != nil {
			return err
		}
		if curRole != "" {
			return model.Conflict("该用户已是此工作区成员，如需调整请使用修改角色")
		}
		now := utcStr(s.now(tctx))
		if err := repo.InsertMember(tctx, q, wsID, u.ID, role, now); err != nil {
			return err
		}
		aid := actor.ID
		wid := wsID
		uid := u.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.MemberAdd, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{"userId": uid, "username": u.Username, "role": role},
		}); err != nil {
			return err
		}
		added = &model.Member{WorkspaceID: wsID, UserID: u.ID, Username: u.Username, DisplayName: u.DisplayName, Role: role, IsActive: true, CreatedAt: now}
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return added, nil
}

func (s *Service) UpdateMemberRole(ctx context.Context, actor *model.User, wsID, userID int64, roleInput string) *model.AppError {
	if actor == nil || !actor.IsSuperAdmin {
		return model.Forbidden("仅超级管理员可修改成员角色")
	}
	role := model.NormalizeMemberRole(roleInput)
	if role == "" {
		return model.BadRequest("成员角色只能是 workspace_admin 或 member")
	}
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		oldRole, err := repo.GetMemberRole(tctx, q, wsID, userID)
		if err != nil {
			return err
		}
		if oldRole == "" {
			return model.NotFound("该用户不是此工作区成员")
		}
		if oldRole == role {
			return nil
		}
		ok, err := repo.UpdateMemberRole(tctx, q, wsID, userID, role)
		if err != nil {
			return err
		}
		if !ok {
			return model.NotFound("该用户不是此工作区成员")
		}
		aid := actor.ID
		wid := wsID
		uid := userID
		return s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.MemberRoleChange, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{"userId": userID, "fromRole": oldRole, "toRole": role},
		})
	})
	if err != nil {
		return model.WrapError(err)
	}
	return nil
}

func (s *Service) RemoveMember(ctx context.Context, actor *model.User, wsID, userID int64) *model.AppError {
	if actor == nil || !actor.IsSuperAdmin {
		return model.Forbidden("仅超级管理员可移除工作区成员")
	}
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		ok, err := repo.DeleteMember(tctx, q, wsID, userID)
		if err != nil {
			return err
		}
		if !ok {
			return model.NotFound("该用户不是此工作区成员")
		}
		aid := actor.ID
		wid := wsID
		uid := userID
		return s.auditQ(tctx, q, audit.Entry{
			WorkspaceID: &wid, ActorID: &aid, Action: audit.MemberRemove, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{"userId": userID},
		})
	})
	if err != nil {
		return model.WrapError(err)
	}
	return nil
}
