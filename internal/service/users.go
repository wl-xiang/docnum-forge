package service

import (
	"context"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/auth"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

type MeResponse struct {
	*model.User
	Workspaces []model.Workspace `json:"workspaces"`
}

func (s *Service) Me(ctx context.Context, u *model.User) (*MeResponse, *model.AppError) {
	ws, err := repo.ListWorkspaces(ctx, s.DB.Read, u.ID, u.IsSuperAdmin)
	if err != nil {
		return nil, model.Internal(err)
	}
	if ws == nil {
		ws = []model.Workspace{}
	}
	return &MeResponse{User: u, Workspaces: ws}, nil
}

func (s *Service) ListUsers(ctx context.Context, actor *model.User, f repo.UserFilter) (*model.Page[model.User], *model.AppError) {
	if !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可管理用户")
	}
	items, total, err := repo.ListUsers(ctx, s.DB.Read, f)
	if err != nil {
		return nil, model.Internal(err)
	}
	// 补齐每个账号在各工作区的真实角色，避免列表把「工作区管理员」误显示为「工作区成员」
	ids := make([]int64, 0, len(items))
	for _, u := range items {
		ids = append(ids, u.ID)
	}
	roles, err := repo.ListUserWorkspaceRoles(ctx, s.DB.Read, ids)
	if err != nil {
		return nil, model.Internal(err)
	}
	for i := range items {
		items[i].WorkspaceRoles = roles[items[i].ID]
	}
	p := f.Page
	if p < 1 {
		p = 1
	}
	ps := f.PageSize
	if ps < 1 {
		ps = 20
	}
	if ps > 100 {
		ps = 100
	}
	return &model.Page[model.User]{Items: items, Total: total, Page: p, PageSize: ps}, nil
}

type CreateUserInput struct {
	Username     string `json:"username"`
	DisplayName  string `json:"displayName"`
	Password     string `json:"password"`
	IsSuperAdmin bool   `json:"isSuperAdmin"`
}

func (s *Service) CreateUser(ctx context.Context, actor *model.User, in CreateUserInput) (*model.User, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可创建用户")
	}
	uName, dName, ae := validateNewUserInput(in.Username, in.DisplayName, in.Password)
	if ae != nil {
		return nil, ae
	}
	// bcrypt outside the write transaction (never inside a transaction).
	hash, err := hashFor(ctx, s, in.Password)
	if err != nil {
		return nil, model.Internal(err)
	}
	var created *model.User
	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		exist, err := repo.GetUserByUsername(tctx, q, uName)
		if err != nil {
			return err
		}
		if exist != nil {
			return model.Conflict("用户账号「" + uName + "」已存在")
		}
		now := utcStr(s.now(tctx))
		u := &model.User{
			Username: uName, DisplayName: dName, PasswordHash: hash,
			IsSuperAdmin: in.IsSuperAdmin, IsActive: true, TokenVersion: 0, CreatedAt: now, UpdatedAt: now,
		}
		if _, err := repo.InsertUser(tctx, q, u); err != nil {
			return err
		}
		aid := actor.ID
		tid := u.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			ActorID: &aid, Action: audit.UserCreate, TargetType: "user", TargetID: &tid,
			Detail: map[string]any{"username": u.Username, "displayName": u.DisplayName, "isSuperAdmin": u.IsSuperAdmin, "password": "***"},
		}); err != nil {
			return err
		}
		created = u
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return created, nil
}

type UpdateUserInput struct {
	DisplayName  *string `json:"displayName"`
	IsSuperAdmin *bool   `json:"isSuperAdmin"`
	IsActive     *bool   `json:"isActive"`
}

func (s *Service) UpdateUser(ctx context.Context, actor *model.User, targetID int64, in UpdateUserInput, forcedAction string) (*model.User, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可修改用户")
	}
	var updated *model.User
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cur, err := repo.GetUserByID(tctx, q, targetID)
		if err != nil {
			return err
		}
		if cur == nil {
			return model.NotFound("用户不存在")
		}
		before := map[string]any{"displayName": cur.DisplayName, "isSuperAdmin": cur.IsSuperAdmin, "isActive": cur.IsActive}
		nextName := cur.DisplayName
		if in.DisplayName != nil {
			n := trimSpace(*in.DisplayName)
			if model.RuneLen(n) < 1 || model.RuneLen(n) > 50 {
				return model.BadRequest("显示名称须为 1–50 个字符")
			}
			nextName = n
		}
		nextSuper := cur.IsSuperAdmin
		if in.IsSuperAdmin != nil {
			nextSuper = *in.IsSuperAdmin
		}
		nextActive := cur.IsActive
		if in.IsActive != nil {
			nextActive = *in.IsActive
		}

		// Last active super admin guard.
		if cur.IsSuperAdmin && cur.IsActive && (!nextSuper || !nextActive) {
			other, err := repo.CountActiveSuperAdminsExcluding(tctx, q, cur.ID)
			if err != nil {
				return err
			}
			if other == 0 {
				return model.Conflict("系统至少需要保留一名启用状态的超级管理员，不能撤销或停用最后一个超管")
			}
		}
		if cur.ID == actor.ID && cur.IsActive && !nextActive {
			return model.BadRequest("不能停用当前登录的本人账号")
		}

		changedStatus := nextActive != cur.IsActive
		changedSuper := nextSuper != cur.IsSuperAdmin
		changedName := nextName != cur.DisplayName
		if !changedStatus && !changedSuper && !changedName {
			updated = cur
			return nil
		}

		action := audit.UserUpdate
		if forcedAction != "" {
			action = forcedAction
		} else if changedStatus {
			if nextActive {
				action = audit.UserEnable
			} else {
				action = audit.UserDisable
			}
		} else if changedSuper {
			if nextSuper {
				action = audit.UserGrantSuper
			} else {
				action = audit.UserRevokeSuper
			}
		}

		cur.DisplayName = nextName
		cur.IsSuperAdmin = nextSuper
		cur.IsActive = nextActive
		if !nextActive {
			cur.TokenVersion++ // disabling revokes all existing tokens immediately
		}
		cur.UpdatedAt = utcStr(s.now(tctx))
		if err := repo.UpdateUser(tctx, q, cur); err != nil {
			return err
		}
		aid := actor.ID
		uid := cur.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			ActorID: &aid, Action: action, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{
				"username": cur.Username, "before": before,
				"after": map[string]any{"displayName": cur.DisplayName, "isSuperAdmin": cur.IsSuperAdmin, "isActive": cur.IsActive},
			},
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

func (s *Service) SetSuperAdmin(ctx context.Context, actor *model.User, targetID int64, grant bool) (*model.User, *model.AppError) {
	b := grant
	act := audit.UserGrantSuper
	if !grant {
		act = audit.UserRevokeSuper
	}
	return s.UpdateUser(ctx, actor, targetID, UpdateUserInput{IsSuperAdmin: &b}, act)
}

// DeleteUser 永久删除一个已停用的账号。
// 业务约束：用户不能直接删除，必须先停用；停用状态可删除，以清理不再使用的账号。
func (s *Service) DeleteUser(ctx context.Context, actor *model.User, targetID int64) *model.AppError {
	if actor == nil || !actor.IsSuperAdmin {
		return model.Forbidden("仅超级管理员可删除用户")
	}
	if actor.ID == targetID {
		return model.BadRequest("不能删除当前登录的本人账号")
	}
	cur, err := repo.GetUserByID(ctx, s.DB.Read, targetID)
	if err != nil {
		return model.Internal(err)
	}
	if cur == nil {
		return model.NotFound("用户不存在")
	}
	if cur.IsActive {
		return model.Conflict("该用户处于启用状态，请先停用后再删除")
	}
	var deletedMembers int64
	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		// 先解除工作区成员关系（workspace_members.user_id 外键指向 users）
		n, derr := repo.DeleteMembersByUsers(tctx, q, []int64{targetID})
		if derr != nil {
			return derr
		}
		deletedMembers = n
		if _, derr := repo.DeleteUser(tctx, q, targetID); derr != nil {
			return derr
		}
		aid := actor.ID
		tid := targetID
		return s.auditQ(tctx, q, audit.Entry{
			ActorID: &aid, Action: audit.UserDelete, TargetType: "user", TargetID: &tid,
			Detail: map[string]any{
				"username": cur.Username, "displayName": cur.DisplayName,
				"removedMemberships": deletedMembers, "wasSuperAdmin": cur.IsSuperAdmin,
			},
		})
	})
	if err != nil {
		return model.WrapError(err)
	}
	return nil
}

type ResetPasswordResult struct {
	Password string `json:"password"` // only returned to super admin in this response
}

func (s *Service) ResetPassword(ctx context.Context, actor *model.User, targetID int64, newPassword string) (*ResetPasswordResult, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可重置密码")
	}
	generated := newPassword == ""
	if generated {
		newPassword = auth.RandomPassword(12)
	}
	if ae := auth.ValidatePasswordPolicy(newPassword); ae != nil {
		return nil, ae
	}
	hash, err := auth.HashPassword(newPassword, s.Cfg.Auth.BcryptCost)
	if err != nil {
		return nil, model.Internal(err)
	}
	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cur, err := repo.GetUserByID(tctx, q, targetID)
		if err != nil {
			return err
		}
		if cur == nil {
			return model.NotFound("用户不存在")
		}
		cur.PasswordHash = hash
		cur.TokenVersion++ // revoke old tokens immediately
		cur.UpdatedAt = utcStr(s.now(tctx))
		if err := repo.UpdateUser(tctx, q, cur); err != nil {
			return err
		}
		aid := actor.ID
		uid := cur.ID
		return s.auditQ(tctx, q, audit.Entry{
			ActorID: &aid, Action: audit.UserResetPassword, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{"username": cur.Username, "operatorId": aid, "password": "***"},
		})
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return &ResetPasswordResult{Password: newPassword}, nil
}
