package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"

	"github.com/wl-xiang/docnum-forge/internal/config"
	"github.com/wl-xiang/docnum-forge/migrations"
)

// Querier is satisfied by both *sql.DB and *sql.Tx.
type Querier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

type DB struct {
	Write   *sql.DB
	Read    *sql.DB
	Path    string
	DataDir string
}

type txKey struct{}

// TxFromContext returns the active write transaction carried by ctx, if any.
func TxFromContext(ctx context.Context) (*sql.Tx, bool) {
	tx, ok := ctx.Value(txKey{}).(*sql.Tx)
	return tx, ok && tx != nil
}

// WithTx runs fn inside a single write transaction. If ctx already carries a
// transaction (e.g. the seed generator's outer transaction), fn joins it instead
// of acquiring a new connection from the single-writer pool. This prevents
// nested-transaction self-deadlocks while keeping service methods reusable.
func (d *DB) WithTx(ctx context.Context, fn func(ctx context.Context) error) (err error) {
	if _, ok := TxFromContext(ctx); ok {
		return fn(ctx)
	}
	tx, err := d.Write.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback()
			panic(p)
		}
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	tctx := context.WithValue(ctx, txKey{}, tx)
	if err = fn(tctx); err != nil {
		return err
	}
	return tx.Commit()
}

// Q returns the active transaction in ctx, or fallback when outside a transaction.
// Inside service write methods always call Q(ctx, d.Write) (never d.Read), so nested
// service calls never touch a different connection.
func Q(ctx context.Context, fallback *sql.DB) Querier {
	if tx, ok := TxFromContext(ctx); ok {
		return tx
	}
	return fallback
}

func encodeURIPath(path string) string {
	p := filepath.ToSlash(path)
	var b strings.Builder
	b.Grow(len(p) + 8)
	b.WriteString("file:")
	for i := 0; i < len(p); i++ {
		c := p[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
			c == '/' || c == ':' || c == '-' || c == '_' || c == '.' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func pragmas(c *config.Config) []string {
	cacheKB := -(c.Database.CacheSizeMB * 1024)
	if cacheKB == 0 {
		cacheKB = -32768
	}
	return []string{
		fmt.Sprintf("_pragma=busy_timeout(%d)", c.Database.BusyTimeoutMS),
		"_pragma=journal_mode(WAL)",
		"_pragma=synchronous(" + strings.ToUpper(c.Database.Synchronous) + ")",
		"_pragma=foreign_keys(1)",
		fmt.Sprintf("_pragma=cache_size(%d)", cacheKB),
	}
}

// Open opens the write pool (1 connection, BEGIN IMMEDIATE) and the read pool.
func Open(c *config.Config) (*DB, error) {
	if err := os.MkdirAll(c.DataDir, 0o755); err != nil {
		return nil, fmt.Errorf("创建数据目录失败: %w", err)
	}
	for _, sub := range []string{"backups", "exports"} {
		if err := os.MkdirAll(filepath.Join(c.DataDir, sub), 0o755); err != nil {
			return nil, fmt.Errorf("创建数据子目录失败: %w", err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(c.Database.Path), 0o755); err != nil {
		return nil, err
	}

	p := pragmas(c)
	writeDSN := encodeURIPath(c.Database.Path) + "?_txlock=immediate&" + strings.Join(p, "&")
	readDSN := encodeURIPath(c.Database.Path) + "?" + strings.Join(p, "&")

	writeDB, err := sql.Open("sqlite", writeDSN)
	if err != nil {
		return nil, err
	}
	writeDB.SetMaxOpenConns(1)
	writeDB.SetMaxIdleConns(1)

	readDB, err := sql.Open("sqlite", readDSN)
	if err != nil {
		_ = writeDB.Close()
		return nil, err
	}
	readDB.SetMaxOpenConns(4)
	readDB.SetMaxIdleConns(4)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := writeDB.PingContext(ctx); err != nil {
		_ = writeDB.Close()
		_ = readDB.Close()
		return nil, fmt.Errorf("连接 SQLite 写库失败: %w", err)
	}
	if err := readDB.PingContext(ctx); err != nil {
		_ = writeDB.Close()
		_ = readDB.Close()
		return nil, fmt.Errorf("连接 SQLite 读库失败: %w", err)
	}

	d := &DB{Write: writeDB, Read: readDB, Path: c.Database.Path, DataDir: c.DataDir}
	if err := d.migrate(ctx); err != nil {
		_ = d.Close()
		return nil, err
	}
	return d, nil
}

// OpenAt opens a database at an explicit path (used by tests and backup helpers).
func OpenAt(path string, busyTimeoutMS int) (*DB, error) {
	cfg := config.Default()
	cfg.Database.Path = path
	cfg.Database.BusyTimeoutMS = busyTimeoutMS
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	c := *cfg
	c.DataDir = filepath.Dir(path)
	c.Database.Path = path
	return Open(&c)
}

func (d *DB) Close() error {
	var e1, e2 error
	if d.Read != nil {
		e1 = d.Read.Close()
	}
	if d.Write != nil {
		e2 = d.Write.Close()
	}
	return errors.Join(e1, e2)
}

func (d *DB) migrate(ctx context.Context) error {
	if _, err := d.Write.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`); err != nil {
		return fmt.Errorf("初始化迁移版本表失败: %w", err)
	}
	applied := map[int]bool{}
	rows, err := d.Read.QueryContext(ctx, `SELECT version FROM schema_migrations`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			_ = rows.Close()
			return err
		}
		applied[v] = true
	}
	_ = rows.Close()

	entries, err := migrations.FS.ReadDir(".")
	if err != nil {
		return err
	}
	type mig struct {
		version int
		name    string
	}
	var pending []mig
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sql") {
			continue
		}
		parts := strings.SplitN(e.Name(), "_", 2)
		v, perr := strconv.Atoi(parts[0])
		if perr != nil {
			return fmt.Errorf("迁移文件名无效: %s", e.Name())
		}
		if !applied[v] {
			pending = append(pending, mig{version: v, name: e.Name()})
		}
	}
	if len(pending) == 0 {
		return nil
	}
	sort.Slice(pending, func(i, j int) bool { return pending[i].version < pending[j].version })

	// Pre-migration backup when an existing database gains new migrations.
	var hasUsers int
	if err := d.Read.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='users'`).Scan(&hasUsers); err != nil {
		return err
	}
	if hasUsers > 0 {
		if _, err := d.Backup(ctx, "pre-migrate"); err != nil {
			return fmt.Errorf("迁移前自动备份失败，已中止迁移: %w", err)
		}
	}

	for _, m := range pending {
		body, err := migrations.FS.ReadFile(m.name)
		if err != nil {
			return err
		}
		err = d.WithTx(ctx, func(tctx context.Context) error {
			tx := Q(tctx, d.Write)
			if _, err := tx.ExecContext(tctx, string(body)); err != nil {
				return fmt.Errorf("执行迁移 %s 失败: %w", m.name, err)
			}
			_, err := tx.ExecContext(tctx, `INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
				m.version, time.Now().UTC().Format(time.RFC3339))
			return err
		})
		if err != nil {
			return err
		}
		slog.Info("数据库迁移已执行", "version", m.version, "file", m.name)
	}
	return nil
}

// Backup creates a consistent snapshot using SQLite VACUUM INTO.
// kind is a label such as "manual", "auto", or "pre-migrate".
func (d *DB) Backup(ctx context.Context, kind string) (string, error) {
	dir := filepath.Join(d.DataDir, "backups")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	name := fmt.Sprintf("docnum-%s.db", time.Now().Format("20060102-150405"))
	if kind != "auto" && kind != "manual" {
		name = fmt.Sprintf("docnum-%s-%s.db", kind, time.Now().Format("20060102-150405"))
	}
	full := filepath.Join(dir, name)
	if _, err := os.Stat(full); err == nil {
		// Avoid same-second collision with an existing file.
		name = fmt.Sprintf("docnum-%s-%03d.db", time.Now().Format("20060102-150405"), time.Now().Nanosecond()%1000)
		full = filepath.Join(dir, name)
	}
	escaped := strings.ReplaceAll(filepath.ToSlash(full), "'", "''")
	// VACUUM INTO cannot run inside a transaction; run on a dedicated connection from Read pool.
	conn, err := d.Read.Conn(ctx)
	if err != nil {
		return "", err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "VACUUM INTO '"+escaped+"'"); err != nil {
		return "", err
	}
	slog.Info("数据库备份已生成", "file", full, "kind", kind)
	return full, nil
}

// PruneBackups keeps the newest keep backup files (docnum-*.db) in Data/backups.
func (d *DB) PruneBackups(keep int) {
	if keep < 1 {
		keep = 30
	}
	files, err := filepath.Glob(filepath.Join(d.DataDir, "backups", "docnum-*.db"))
	if err != nil || len(files) <= keep {
		return
	}
	sort.Slice(files, func(i, j int) bool {
		fi, e1 := os.Stat(files[i])
		fj, e2 := os.Stat(files[j])
		if e1 != nil || e2 != nil {
			return files[i] > files[j]
		}
		return fi.ModTime().After(fj.ModTime())
	})
	for _, f := range files[keep:] {
		if err := os.Remove(f); err != nil {
			slog.Warn("清理过期备份文件失败", "file", filepath.Base(f), "err", err)
		}
	}
}
