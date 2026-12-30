package service

import (
	"context"

	"github.com/wl-xiang/docnum-forge/internal/auth"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

func ctxBackground() context.Context { return context.Background() }

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func withMetaIP(ctx context.Context, ip string) context.Context {
	m := model.MetaFromContext(ctx)
	m.IP = ip
	return model.WithMeta(ctx, m)
}

func hashFor(ctx context.Context, s *Service, plaintext string) (string, error) {
	if hm, ok := ctx.Value(hashMapKey{}).(map[string]string); ok && hm != nil {
		if h, found := hm[plaintext]; found && h != "" {
			return h, nil
		}
	}
	return auth.HashPassword(plaintext, s.Cfg.Auth.BcryptCost)
}

func nonNilStrings(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}

func mapKeysStrings(m map[string][]int) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
