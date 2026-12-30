package model

import "context"

type ctxKey int

const (
	ctxUser ctxKey = iota
	ctxMeta
	ctxWorkspaceAccess
)

// RequestMeta is shared by pointer across middlewares so outer access logging sees inner values.
type RequestMeta struct {
	TraceID     string
	IP          string
	UserID      int64
	WorkspaceID int64
}

func WithUser(ctx context.Context, u *User) context.Context {
	return context.WithValue(ctx, ctxUser, u)
}

func UserFromContext(ctx context.Context) *User {
	u, _ := ctx.Value(ctxUser).(*User)
	return u
}

func WithMeta(ctx context.Context, m *RequestMeta) context.Context {
	return context.WithValue(ctx, ctxMeta, m)
}

func MetaFromContext(ctx context.Context) *RequestMeta {
	m, _ := ctx.Value(ctxMeta).(*RequestMeta)
	if m == nil {
		return &RequestMeta{}
	}
	return m
}

// WorkspaceAccess describes the caller's effective access to a workspace.
type WorkspaceAccess struct {
	Workspace Workspace
	Role      string // super_admin | workspace_admin | member
	IsAdmin   bool   // workspace admin or super admin
}

func WithWorkspaceAccess(ctx context.Context, a *WorkspaceAccess) context.Context {
	return context.WithValue(ctx, ctxWorkspaceAccess, a)
}

func WorkspaceAccessFromContext(ctx context.Context) *WorkspaceAccess {
	a, _ := ctx.Value(ctxWorkspaceAccess).(*WorkspaceAccess)
	return a
}
