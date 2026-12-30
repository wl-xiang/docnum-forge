package service

import (
	"context"
	"crypto/subtle"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/auth"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

var (
	dummyHashOnce sync.Once
	dummyHash     string
)

func timingDummyHash() string {
	dummyHashOnce.Do(func() {
		dummyHash, _ = auth.HashPassword("docnum-timing-equalizer-9f8e7d", 10)
	})
	return dummyHash
}

// IssueSetupToken creates (or returns existing) in-memory setup token valid 10 minutes.
func (s *Service) IssueSetupToken() (string, error) {
	count, err := repo.CountUsers(ctxBackground(), s.DB.Read)
	if err != nil {
		return "", err
	}
	if count > 0 {
		return "", nil
	}
	s.setupMu.Lock()
	defer s.setupMu.Unlock()
	if s.setupToken != "" && !s.setupUsed && time.Now().Before(s.setupExpiresAt) {
		return s.setupToken, nil
	}
	tok, err := auth.GenerateToken()
	if err != nil {
		return "", err
	}
	s.setupToken = tok
	s.setupExpiresAt = time.Now().Add(10 * time.Minute)
	s.setupUsed = false
	return tok, nil
}

func (s *Service) SetupInfo() map[string]any {
	count, err := repo.CountUsers(ctxBackground(), s.DB.Read)
	return map[string]any{
		"needSetup": err == nil && count == 0,
	}
}

func (s *Service) setupTokenValid(token string) bool {
	s.setupMu.Lock()
	defer s.setupMu.Unlock()
	if s.setupUsed || s.setupToken == "" || time.Now().After(s.setupExpiresAt) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(s.setupToken), []byte(token)) == 1
}

func (s *Service) consumeSetupToken() {
	s.setupMu.Lock()
	defer s.setupMu.Unlock()
	s.setupUsed = true
	s.setupToken = ""
}

func validateNewUserInput(username, displayName, password string) (string, string, *model.AppError) {
	u := model.NormalizeUsername(username)
	if !model.ValidUsername(u) {
		return "", "", model.BadRequest("登录名须为 4–32 位字母、数字、下划线、点或中划线")
	}
	name := trimSpace(displayName)
	if model.RuneLen(name) < 1 || model.RuneLen(name) > 50 {
		return "", "", model.BadRequest("显示名称须为 1–50 个字符")
	}
	if ae := auth.ValidatePasswordPolicy(password); ae != nil {
		return "", "", ae
	}
	return u, name, nil
}

type SetupInput struct {
	Token       string `json:"token"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
	ConfirmPass string `json:"confirmPassword"`
}

type AuthResult struct {
	Token     string      `json:"token"`
	ExpiresAt string      `json:"expiresAt"`
	User      *model.User `json:"user"`
}

func (s *Service) Setup(ctx context.Context, in SetupInput) (*AuthResult, *model.AppError) {
	if !s.setupTokenValid(in.Token) {
		return nil, model.Forbidden("初始化令牌无效、已过期或已使用，请重启服务获取新令牌")
	}
	if in.ConfirmPass != "" && in.ConfirmPass != in.Password {
		return nil, model.BadRequest("两次输入的密码不一致")
	}
	uName, dName, ae := validateNewUserInput(in.Username, in.DisplayName, in.Password)
	if ae != nil {
		return nil, ae
	}
	hash, err := auth.HashPassword(in.Password, s.Cfg.Auth.BcryptCost)
	if err != nil {
		return nil, model.Internal(err)
	}
	var created *model.User
	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		count, err := repo.CountUsers(tctx, q)
		if err != nil {
			return err
		}
		if count > 0 {
			return model.BadRequest("系统已完成初始化，请直接登录")
		}
		now := utcStr(s.now(tctx))
		u := &model.User{
			Username: uName, DisplayName: dName, PasswordHash: hash,
			IsSuperAdmin: true, IsActive: true, TokenVersion: 0, CreatedAt: now, UpdatedAt: now,
		}
		if _, err := repo.InsertUser(tctx, q, u); err != nil {
			return err
		}
		uid := u.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			ActorID: &uid, Action: audit.SystemSetup, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{"username": u.Username, "via": "web_setup"},
		}); err != nil {
			return err
		}
		created = u
		return nil
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	s.consumeSetupToken()
	tok, exp, err := s.JWT.Generate(created, s.now(ctx))
	if err != nil {
		return nil, model.Internal(err)
	}
	return &AuthResult{Token: tok, ExpiresAt: utcStr(exp), User: created}, nil
}

// InitAdminCLI creates a super admin from the command line.
func (s *Service) InitAdminCLI(ctx context.Context, name, displayName, password string) (*model.User, *model.AppError) {
	if displayName == "" {
		displayName = name
	}
	uName, dName, ae := validateNewUserInput(name, displayName, password)
	if ae != nil {
		return nil, ae
	}
	hash, err := auth.HashPassword(password, s.Cfg.Auth.BcryptCost)
	if err != nil {
		return nil, model.Internal(err)
	}
	var created *model.User
	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cnt, err := repo.CountUsers(tctx, q)
		if err != nil {
			return err
		}
		if cnt > 0 {
			return model.Conflict("系统已完成初始化（已存在用户），init-admin 仅用于首次无人值守初始化；新增超管请登录后由超管在「用户管理」中操作")
		}
		exist, err := repo.GetUserByUsername(tctx, q, uName)
		if err != nil {
			return err
		}
		if exist != nil {
			return model.Conflict("登录名「" + uName + "」已存在")
		}
		now := utcStr(s.now(tctx))
		u := &model.User{
			Username: uName, DisplayName: dName, PasswordHash: hash,
			IsSuperAdmin: true, IsActive: true, TokenVersion: 0, CreatedAt: now, UpdatedAt: now,
		}
		if _, err := repo.InsertUser(tctx, q, u); err != nil {
			return err
		}
		uid := u.ID
		if err := s.auditQ(tctx, q, audit.Entry{
			ActorID: &uid, Action: audit.SystemSetup, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{"username": u.Username, "via": "cli"},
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

func (s *Service) Login(ctx context.Context, username, password, ip string) (*AuthResult, *model.AppError) {
	uName := model.NormalizeUsername(username)
	if uName == "" || password == "" {
		return nil, model.BadRequest("请输入登录名和密码")
	}
	now := s.now(ctx)
	ctxIP := withMetaIP(ctx, ip)
	if rem := s.Limiter.LockedRemaining(uName, now); rem > 0 {
		mins := int((rem + time.Minute - 1) / time.Minute)
		_ = s.auditOutside(ctxIP, audit.Entry{
			Action: audit.AuthLoginFailed, TargetType: "user",
			Detail: map[string]any{"username": uName, "reason": "locked"}, IP: ip,
		})
		return nil, model.TooMany(fmt.Sprintf("连续密码错误次数过多，请 %d 分钟后再试", maxInt(mins, 1)))
	}

	u, err := repo.GetUserByUsername(ctx, s.DB.Read, uName)
	if err != nil {
		return nil, model.Internal(err)
	}
	pwOK := false
	if u == nil {
		_ = auth.CheckPassword(timingDummyHash(), password)
	} else {
		pwOK = auth.CheckPassword(u.PasswordHash, password)
	}
	if u == nil || !pwOK {
		locked := s.Limiter.RecordFailure(uName, now)
		reason := "invalid_password"
		if locked {
			reason = "locked_now"
		}
		_ = s.auditOutside(ctxIP, audit.Entry{
			Action: audit.AuthLoginFailed, TargetType: "user",
			Detail: map[string]any{"username": uName, "reason": reason}, IP: ip,
		})
		slog.Warn("登录失败", "login_name", uName, "ip", ip, "locked", locked)
		if locked {
			return nil, model.TooMany(fmt.Sprintf("连续密码错误已达 %d 次，账号锁定 %d 分钟", s.Cfg.Auth.LoginMaxAttempts, s.Cfg.Auth.LoginLockMinutes))
		}
		return nil, model.Unauthorized("用户名或密码错误")
	}
	if !u.IsActive {
		_ = s.auditOutside(ctxIP, audit.Entry{
			ActorID: &u.ID, Action: audit.AuthLoginFailed, TargetType: "user", TargetID: &u.ID,
			Detail: map[string]any{"username": uName, "reason": "disabled"}, IP: ip,
		})
		return nil, model.Forbidden("账号已停用，请联系管理员")
	}
	s.Limiter.Reset(uName)
	uid := u.ID
	if err := s.auditOutside(ctxIP, audit.Entry{
		ActorID: &uid, Action: audit.AuthLoginSuccess, TargetType: "user", TargetID: &uid,
		Detail: map[string]any{"username": u.Username}, IP: ip,
	}); err != nil {
		slog.Error("写入登录审计失败", "err", err)
	}
	token, exp, err := s.JWT.Generate(u, now)
	if err != nil {
		return nil, model.Internal(err)
	}
	return &AuthResult{Token: token, ExpiresAt: utcStr(exp), User: u}, nil
}

func (s *Service) AuthenticateToken(ctx context.Context, raw string) (*model.User, *model.AppError) {
	claims, err := s.JWT.Parse(raw)
	if err != nil {
		return nil, model.Unauthorized("登录状态已失效，请重新登录")
	}
	u, err := repo.GetUserByID(ctx, s.DB.Read, claims.UID)
	if err != nil {
		return nil, model.Internal(err)
	}
	if u == nil || !u.IsActive || u.TokenVersion != claims.TokenVersion {
		return nil, model.Unauthorized("登录状态已失效，请重新登录")
	}
	return u, nil
}

func (s *Service) Logout(ctx context.Context) *model.AppError {
	u := model.UserFromContext(ctx)
	if u == nil {
		return model.Unauthorized("请先登录")
	}
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		cur, err := repo.GetUserByID(tctx, q, u.ID)
		if err != nil {
			return err
		}
		if cur == nil {
			return model.Unauthorized("登录状态已失效")
		}
		cur.TokenVersion++
		cur.UpdatedAt = utcStr(s.now(tctx))
		if err := repo.UpdateUser(tctx, q, cur); err != nil {
			return err
		}
		return s.auditQ(tctx, q, audit.Entry{
			ActorID: &u.ID, Action: audit.AuthLogout, TargetType: "user", TargetID: &u.ID,
			Detail: map[string]any{"username": u.Username},
		})
	})
	if err != nil {
		return model.WrapError(err)
	}
	return nil
}

type ChangePasswordInput struct {
	OldPassword string `json:"oldPassword"`
	NewPassword string `json:"newPassword"`
}

func (s *Service) ChangePassword(ctx context.Context, in ChangePasswordInput) (*AuthResult, *model.AppError) {
	u := model.UserFromContext(ctx)
	if u == nil {
		return nil, model.Unauthorized("请先登录")
	}
	if ae := auth.ValidatePasswordPolicy(in.NewPassword); ae != nil {
		return nil, ae
	}
	cur, err := repo.GetUserByID(ctx, s.DB.Read, u.ID)
	if err != nil || cur == nil {
		return nil, model.Unauthorized("登录状态已失效")
	}
	if !auth.CheckPassword(cur.PasswordHash, in.OldPassword) {
		return nil, model.BadRequest("当前密码不正确")
	}
	hash, err := auth.HashPassword(in.NewPassword, s.Cfg.Auth.BcryptCost)
	if err != nil {
		return nil, model.Internal(err)
	}
	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		fresh, err := repo.GetUserByID(tctx, q, cur.ID)
		if err != nil {
			return err
		}
		if fresh == nil || !auth.CheckPassword(fresh.PasswordHash, in.OldPassword) {
			return model.BadRequest("当前密码不正确")
		}
		fresh.PasswordHash = hash
		fresh.TokenVersion++
		fresh.UpdatedAt = utcStr(s.now(tctx))
		if err := repo.UpdateUser(tctx, q, fresh); err != nil {
			return err
		}
		cur.TokenVersion = fresh.TokenVersion
		cur.PasswordHash = hash
		cur.UpdatedAt = fresh.UpdatedAt
		uid := cur.ID
		return s.auditQ(tctx, q, audit.Entry{
			ActorID: &uid, Action: audit.AuthChangePassword, TargetType: "user", TargetID: &uid,
			Detail: map[string]any{"userId": uid},
		})
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	token, exp, err := s.JWT.Generate(cur, s.now(ctx))
	if err != nil {
		return nil, model.Internal(err)
	}
	return &AuthResult{Token: token, ExpiresAt: utcStr(exp), User: cur}, nil
}
