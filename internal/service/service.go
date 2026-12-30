package service

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/auth"
	"github.com/wl-xiang/docnum-forge/internal/config"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

type userPreviewCache struct {
	mu           sync.Mutex
	report       *model.UserImportPreview
	actorID      int64
	createdAt    time.Time
	expiresAt    time.Time
	commitResult *model.UserImportCommitResult
}

type historyPreviewCache struct {
	mu           sync.Mutex
	report       *model.HistoryImportPreview
	actorID      int64
	createdAt    time.Time
	expiresAt    time.Time
	commitResult *model.HistoryImportCommitResult
}

type Service struct {
	Cfg     *config.Config
	DB      *db.DB
	JWT     *auth.JWTManager
	Limiter *auth.LoginLimiter

	setupMu        sync.Mutex
	setupToken     string
	setupExpiresAt time.Time
	setupUsed      bool

	previewMu       sync.Mutex
	userPreviews    map[string]*userPreviewCache
	historyPreviews map[string]*historyPreviewCache

	historyLocks sync.Map // workspaceID -> *sync.Mutex
	seedMu       sync.Mutex

	consistencyMu sync.RWMutex
	consistency   *db.ConsistencyReport
}

func New(cfg *config.Config, d *db.DB, jwtKey []byte) *Service {
	return &Service{
		Cfg:             cfg,
		DB:              d,
		JWT:             auth.NewJWTManager(jwtKey, cfg.Auth.TokenTTLHours),
		Limiter:         auth.NewLoginLimiter(cfg.Auth.LoginMaxAttempts, cfg.Auth.LoginLockMinutes),
		userPreviews:    make(map[string]*userPreviewCache),
		historyPreviews: make(map[string]*historyPreviewCache),
	}
}

type clockKey struct{}
type hashMapKey struct{}

func withClock(ctx context.Context, t time.Time) context.Context {
	return context.WithValue(ctx, clockKey{}, t)
}

func withHashMap(ctx context.Context, m map[string]string) context.Context {
	return context.WithValue(ctx, hashMapKey{}, m)
}

func (s *Service) now(ctx context.Context) time.Time {
	if t, ok := ctx.Value(clockKey{}).(time.Time); ok && !t.IsZero() {
		return t
	}
	return time.Now()
}

func utcStr(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func trimSpace(s string) string { return strings.TrimSpace(s) }

// tx executes fn in a write transaction (or joins an outer transaction already in ctx).
// The injected q is ALWAYS the transaction handle when inside a transaction.
func (s *Service) tx(ctx context.Context, fn func(ctx context.Context, q db.Querier) error) error {
	err := s.DB.WithTx(ctx, func(tctx context.Context) error {
		return fn(tctx, db.Q(tctx, s.DB.Write))
	})
	if err != nil {
		return model.WrapError(err)
	}
	return nil
}

func (s *Service) SetConsistencyReport(rep *db.ConsistencyReport) {
	s.consistencyMu.Lock()
	defer s.consistencyMu.Unlock()
	s.consistency = rep
}

func (s *Service) ConsistencyReport() *db.ConsistencyReport {
	s.consistencyMu.RLock()
	defer s.consistencyMu.RUnlock()
	return s.consistency
}
