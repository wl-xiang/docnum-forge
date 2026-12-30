package service

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

type BackupFileInfo struct {
	FileName string `json:"fileName"`
	FilePath string `json:"filePath"`
	Size     int64  `json:"size"`
	ModTime  string `json:"modTime"`
}

func (s *Service) ManualBackup(ctx context.Context, actor *model.User) (*BackupFileInfo, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可执行手动备份")
	}
	path, err := s.DB.Backup(ctx, "manual")
	if err != nil {
		return nil, model.Internal(err)
	}
	s.DB.PruneBackups(s.Cfg.Backup.Keep)
	st, err := os.Stat(path)
	if err != nil {
		return nil, model.Internal(err)
	}
	aid := actor.ID
	_ = s.auditOutside(ctx, audit.Entry{
		ActorID: &aid, Action: audit.SystemBackup, TargetType: "backup",
		Detail: map[string]any{"fileName": filepath.Base(path), "size": st.Size(), "trigger": "manual"},
	})
	return &BackupFileInfo{FileName: filepath.Base(path), FilePath: path, Size: st.Size(), ModTime: utcStr(st.ModTime())}, nil
}

func (s *Service) ListBackups(ctx context.Context, actor *model.User) ([]BackupFileInfo, *model.AppError) {
	if actor == nil || !actor.IsSuperAdmin {
		return nil, model.Forbidden("仅超级管理员可查看备份列表")
	}
	dir := filepath.Join(s.DB.DataDir, "backups")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []BackupFileInfo{}, nil
		}
		return nil, model.Internal(err)
	}
	out := []BackupFileInfo{}
	for _, e := range entries {
		if e.IsDir() || !strings.HasPrefix(e.Name(), "docnum-") || !strings.HasSuffix(e.Name(), ".db") {
			continue
		}
		st, err := e.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(dir, e.Name())
		out = append(out, BackupFileInfo{FileName: e.Name(), FilePath: full, Size: st.Size(), ModTime: utcStr(st.ModTime())})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ModTime > out[j].ModTime })
	return out, nil
}

// RunBackupScheduler triggers automatic backups daily at configured hour:minute (no cron dependency).
func (s *Service) RunBackupScheduler(ctx context.Context) {
	if !s.Cfg.Backup.Enabled {
		return
	}
	loc := s.Cfg.Location()
	for {
		now := time.Now().In(loc)
		next := time.Date(now.Year(), now.Month(), now.Day(), s.Cfg.Backup.Hour, s.Cfg.Backup.Minute, 0, 0, loc)
		if !next.After(now) {
			next = next.Add(24 * time.Hour)
		}
		timer := time.NewTimer(time.Until(next))
		slog.Info("自动备份调度已就绪", "nextRun", next.Format("2006-01-02 15:04:05"))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			path, err := s.DB.Backup(context.Background(), "auto")
			if err != nil {
				slog.Error("每日自动备份失败", "err", err)
				continue
			}
			s.DB.PruneBackups(s.Cfg.Backup.Keep)
			_ = s.auditOutside(ctx, audit.Entry{
				Action: audit.SystemBackup, TargetType: "backup",
				Detail: map[string]any{"fileName": filepath.Base(path), "trigger": "schedule"},
			})
		}
	}
}
