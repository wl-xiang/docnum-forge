package service

import (
	"context"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

type auditEntry = audit.Entry

// auditQ writes an audit record through the given querier q (pass tx inside transactions).
func (s *Service) auditQ(ctx context.Context, q db.Querier, e audit.Entry) error {
	if e.CreatedAt == "" {
		e.CreatedAt = utcStr(s.now(ctx))
	}
	if e.IP == "" {
		e.IP = model.MetaFromContext(ctx).IP
	}
	if e.ActorID == nil {
		if u := model.UserFromContext(ctx); u != nil {
			uid := u.ID
			e.ActorID = &uid
		}
	}
	return audit.Write(ctx, q, e)
}

// auditOutside writes a standalone audit record outside any transaction (login/export).
func (s *Service) auditOutside(ctx context.Context, e audit.Entry) error {
	return s.auditQ(ctx, s.DB.Write, e)
}
