package config

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	_ "time/tzdata" // embed IANA tz database so Windows offline hosts load Asia/Shanghai reliably
)

type ServerConfig struct {
	Host            string   `json:"host"`
	Port            int      `json:"port"`
	ReadTimeoutSec  int      `json:"read_timeout_sec"`
	WriteTimeoutSec int      `json:"write_timeout_sec"`
	CORSOrigins     []string `json:"cors_origins"`
}

type DatabaseConfig struct {
	Path          string `json:"path"`
	BusyTimeoutMS int    `json:"busy_timeout_ms"`
	Synchronous   string `json:"synchronous"`
	CacheSizeMB   int    `json:"cache_size_mb"`
}

type AuthConfig struct {
	TokenTTLHours    int `json:"token_ttl_hours"`
	BcryptCost       int `json:"bcrypt_cost"`
	LoginMaxAttempts int `json:"login_max_attempts"`
	LoginLockMinutes int `json:"login_lock_minutes"`
}

type AppConfig struct {
	SiteName            string `json:"site_name"`
	Timezone            string `json:"timezone"`
	PendingTimeoutDays  int    `json:"pending_timeout_days"`
	DuplicateTitleGuard bool   `json:"duplicate_title_guard"`
	EnableSeed          bool   `json:"enable_seed"`
	AuditRetentionDays  int    `json:"audit_retention_days"`
}

type BackupConfig struct {
	Enabled bool `json:"enabled"`
	Hour    int  `json:"hour"`
	Minute  int  `json:"minute"`
	Keep    int  `json:"keep"`
}

type LogConfig struct {
	Level  string `json:"level"`
	Format string `json:"format"`
}

type Config struct {
	Server   ServerConfig   `json:"server"`
	Database DatabaseConfig `json:"database"`
	Auth     AuthConfig     `json:"auth"`
	App      AppConfig      `json:"app"`
	Backup   BackupConfig   `json:"backup"`
	Log      LogConfig      `json:"log"`

	// Resolved runtime paths (not serialized).
	ExeDir     string `json:"-"`
	DataDir    string `json:"-"`
	JWTKeyPath string `json:"-"`
}

type Overrides struct {
	Host                 string
	Port                 int
	EnableSeed           *bool
	SkipConsistencyCheck bool
}

func Default() *Config {
	return &Config{
		Server: ServerConfig{
			Host:            "0.0.0.0",
			Port:            8080,
			ReadTimeoutSec:  15,
			WriteTimeoutSec: 30,
		},
		Database: DatabaseConfig{
			Path:          "Data/docnum.db",
			BusyTimeoutMS: 5000,
			Synchronous:   "FULL",
			CacheSizeMB:   32,
		},
		Auth: AuthConfig{
			TokenTTLHours:    12,
			BcryptCost:       10,
			LoginMaxAttempts: 5,
			LoginLockMinutes: 5,
		},
		App: AppConfig{
			SiteName:            "文号分配系统",
			Timezone:            "Asia/Shanghai",
			PendingTimeoutDays:  0,
			DuplicateTitleGuard: true,
			EnableSeed:          false,
			AuditRetentionDays:  730,
		},
		Backup: BackupConfig{
			Enabled: true,
			Hour:    3,
			Minute:  15,
			Keep:    30,
		},
		Log: LogConfig{Level: "info", Format: "text"},
	}
}

// ExecutableDir returns the directory containing the current executable.
func ExecutableDir() string {
	exe, err := os.Executable()
	if err != nil {
		wd, _ := os.Getwd()
		return wd
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return filepath.Dir(exe)
}

// Load reads config.json (creating a default one when absent), applies flag overrides,
// resolves relative paths against exeDir, validates values, and ensures the JWT secret exists.
func Load(exeDir string, pathOverride string, ov Overrides) (*Config, error) {
	if exeDir == "" {
		exeDir = ExecutableDir()
	}
	absExeDir, err := filepath.Abs(exeDir)
	if err != nil {
		return nil, err
	}
	cfgPath := filepath.Join(absExeDir, "config.json")
	if pathOverride != "" {
		if filepath.IsAbs(pathOverride) {
			cfgPath = pathOverride
		} else {
			cfgPath = filepath.Join(absExeDir, pathOverride)
		}
	}

	cfg := Default()
	if raw, err := os.ReadFile(cfgPath); err == nil {
		// Decode over defaults so omitted keys keep defaults.
		if err := json.Unmarshal(raw, cfg); err != nil {
			return nil, fmt.Errorf("解析配置文件 %s 失败: %w", cfgPath, err)
		}
	} else if errors.Is(err, os.ErrNotExist) {
		raw, merr := json.MarshalIndent(cfg, "", "  ")
		if merr != nil {
			return nil, merr
		}
		if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
			return nil, err
		}
		if err := os.WriteFile(cfgPath, append(raw, '\n'), 0o600); err != nil {
			return nil, fmt.Errorf("写入默认配置文件失败: %w", err)
		}
	} else {
		return nil, fmt.Errorf("读取配置文件失败: %w", err)
	}

	if ov.Host != "" {
		cfg.Server.Host = ov.Host
	}
	if ov.Port != 0 {
		cfg.Server.Port = ov.Port
	}
	if ov.EnableSeed != nil {
		cfg.App.EnableSeed = *ov.EnableSeed
	}

	cfg.ExeDir = absExeDir
	cfg.Database.Path = resolvePath(absExeDir, cfg.Database.Path)
	cfg.DataDir = filepath.Dir(cfg.Database.Path)
	cfg.JWTKeyPath = filepath.Join(cfg.DataDir, "jwt_secret.key")

	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return cfg, nil
}

func resolvePath(base, p string) string {
	p = strings.TrimSpace(p)
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Clean(filepath.Join(base, filepath.FromSlash(p)))
}

func (c *Config) Validate() error {
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		return fmt.Errorf("server.port 必须在 1-65535 之间")
	}
	if c.Database.BusyTimeoutMS < 100 {
		c.Database.BusyTimeoutMS = 5000
	}
	switch strings.ToUpper(c.Database.Synchronous) {
	case "FULL", "NORMAL", "EXTRA":
	default:
		c.Database.Synchronous = "FULL"
	}
	if c.Auth.TokenTTLHours <= 0 {
		c.Auth.TokenTTLHours = 12
	}
	if c.Auth.BcryptCost < 4 || c.Auth.BcryptCost > 14 {
		c.Auth.BcryptCost = 10
	}
	if c.Auth.LoginMaxAttempts <= 0 {
		c.Auth.LoginMaxAttempts = 5
	}
	if c.Auth.LoginLockMinutes <= 0 {
		c.Auth.LoginLockMinutes = 5
	}
	if c.App.Timezone == "" {
		c.App.Timezone = "Asia/Shanghai"
	}
	if _, err := time.LoadLocation(c.App.Timezone); err != nil {
		return fmt.Errorf("app.timezone 无效: %s", c.App.Timezone)
	}
	if c.App.AuditRetentionDays < 1 {
		c.App.AuditRetentionDays = 730
	}
	if c.Backup.Hour < 0 || c.Backup.Hour > 23 || c.Backup.Minute < 0 || c.Backup.Minute > 59 {
		return fmt.Errorf("backup.hour/minute 超出合法范围")
	}
	if c.Backup.Keep < 1 {
		c.Backup.Keep = 30
	}
	return nil
}

func (c *Config) Location() *time.Location {
	loc, err := time.LoadLocation(c.App.Timezone)
	if err != nil {
		return time.FixedZone("CST", 8*3600)
	}
	return loc
}

// EnsureJWTSecret loads or creates the persistent 256-bit HMAC key in Data/.
func (c *Config) EnsureJWTSecret() ([]byte, error) {
	if err := os.MkdirAll(c.DataDir, 0o755); err != nil {
		return nil, err
	}
	if raw, err := os.ReadFile(c.JWTKeyPath); err == nil {
		key, derr := hex.DecodeString(strings.TrimSpace(string(raw)))
		if derr == nil && len(key) >= 32 {
			return key, nil
		}
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	encoded := []byte(hex.EncodeToString(key) + "\n")
	if err := os.WriteFile(c.JWTKeyPath, encoded, 0o600); err != nil {
		return nil, err
	}
	_ = os.Chmod(c.JWTKeyPath, 0o600)
	return key, nil
}
