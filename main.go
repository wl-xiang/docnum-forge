package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	_ "modernc.org/sqlite"

	"github.com/wl-xiang/docnum-forge/internal/config"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/httpapi"
	"github.com/wl-xiang/docnum-forge/internal/service"
	"github.com/wl-xiang/docnum-forge/internal/version"
)

//go:embed all:dist
var embeddedDist embed.FS

// extractFlag removes a named flag (supporting "--k v" and "--k=v") from args anywhere in the slice.
func extractFlag(args []string, name string) (value string, found bool, rest []string) {
	full := "--" + name
	short := "-" + name
	rest = make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == full || a == short {
			if i+1 < len(args) {
				value = args[i+1]
				found = true
				i++
			} else {
				value = ""
				found = true
			}
			continue
		}
		if strings.HasPrefix(a, full+"=") {
			value = strings.TrimPrefix(a, full+"=")
			found = true
			continue
		}
		if strings.HasPrefix(a, short+"=") {
			value = strings.TrimPrefix(a, short+"=")
			found = true
			continue
		}
		rest = append(rest, a)
	}
	return value, found, rest
}

func hasArg(args []string, target string) bool {
	for _, a := range args {
		if a == target {
			return true
		}
	}
	return false
}

func setupLogger(levelStr, format string) {
	var lv slog.Level
	switch strings.ToLower(levelStr) {
	case "debug":
		lv = slog.LevelDebug
	case "warn", "warning":
		lv = slog.LevelWarn
	case "error":
		lv = slog.LevelError
	default:
		lv = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{Level: lv}
	var h slog.Handler
	if strings.ToLower(format) == "json" {
		h = slog.NewJSONHandler(os.Stdout, opts)
	} else {
		h = slog.NewTextHandler(os.Stdout, opts)
	}
	slog.SetDefault(slog.New(h))
}

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	// Subcommands
	if len(args) > 0 && args[0] == "init-admin" {
		return runInitAdmin(args[1:])
	}
	// Also allow global --config before subcommand: `docnum-hub --config x init-admin ...`
	if _, _, rem := extractFlag(args, "config"); hasArg(rem, "init-admin") {
		idx := -1
		for i, a := range args {
			if a == "init-admin" {
				idx = i
				break
			}
		}
		sub := append(append([]string{}, args[:idx]...), args[idx+1:]...)
		return runInitAdmin(sub)
	}

	fsFlags := flag.NewFlagSet("docnum-hub", flag.ContinueOnError)
	fsFlags.SetOutput(os.Stderr)
	configPath := fsFlags.String("config", "", "config.json 路径（默认取可执行文件同级 config.json）")
	host := fsFlags.String("host", "", "监听地址（覆盖 config.json）")
	port := fsFlags.Int("port", 0, "监听端口（覆盖 config.json）")
	enableSeed := fsFlags.Bool("enable-seed", false, "开启测试数据生成接口（超管专属）")
	skipCheck := fsFlags.Bool("skip-consistency-check", false, "跳过启动号池一致性自检（仅供排障）")
	showVersion := fsFlags.Bool("version", false, "打印版本信息后退出")
	fsFlags.Usage = func() {
		fmt.Fprintf(os.Stderr, "文号分配系统 docnum-hub %s\n\n用法:\n  docnum-hub [flags]\n  docnum-hub init-admin --name admin --password '***' [--display-name 显示名] [--config 路径]\n\n参数:\n", version.Version)
		fsFlags.PrintDefaults()
	}
	if err := fsFlags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if *showVersion || hasArg(args, "version") {
		fmt.Printf("docnum-hub %s (commit=%s, built=%s)\n", version.Version, version.Commit, version.BuildTime)
		return 0
	}

	// Detect whether --enable-seed was explicitly provided.
	seedExplicit := false
	seedVal := *enableSeed
	fsFlags.Visit(func(f *flag.Flag) {
		if f.Name == "enable-seed" {
			seedExplicit = true
			seedVal = *enableSeed
		}
	})

	exeDir := config.ExecutableDir()
	// Allow --exe-dir for tests/special deployments via env override.
	if v := os.Getenv("DOCNUM_EXE_DIR"); v != "" {
		exeDir = v
	}
	ov := config.Overrides{
		Host: *host, Port: *port,
		SkipConsistencyCheck: *skipCheck,
	}
	if seedExplicit {
		ov.EnableSeed = &seedVal
	}
	cfg, err := config.Load(exeDir, *configPath, ov)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[FATAL] 配置加载失败: %v\n", err)
		return 1
	}
	setupLogger(cfg.Log.Level, cfg.Log.Format)

	jwtKey, err := cfg.EnsureJWTSecret()
	if err != nil {
		fmt.Fprintf(os.Stderr, "[FATAL] 生成/读取 JWT 密钥失败: %v\n", err)
		return 1
	}

	// Pre-migration backup is handled precisely inside db.migrate: only when an existing
	// database actually has pending schema migrations to apply.

	d, err := db.Open(cfg)
	if err != nil {
		slog.Error("数据库初始化失败", "err", err)
		fmt.Fprintf(os.Stderr, "[FATAL] 数据库初始化失败: %v\n", err)
		return 1
	}
	defer d.Close()

	svc := service.New(cfg, d, jwtKey)

	// Startup consistency check (§4.8.2).
	checkCtx, cancelCheck := context.WithTimeout(context.Background(), 30*time.Second)
	rep := d.CheckConsistency(checkCtx)
	cancelCheck()
	if *skipCheck {
		rep.Skipped = true
		slog.Warn("WARNING: 已通过 --skip-consistency-check 跳过号池一致性自检，仅供排障使用")
		fmt.Fprintln(os.Stderr, "WARNING: 已通过 --skip-consistency-check 跳过号池一致性自检，仅供排障使用")
	} else if !rep.OK {
		slog.Error("号池一致性自检未通过，拒绝启动", "detail", rep.Error(), "issues", len(rep.Issues))
		fmt.Fprintf(os.Stderr, "[FATAL] 号池一致性自检未通过，服务拒绝启动。请从 Data/backups 恢复备份后重试。\n  %s\n", rep.Error())
		for i, iss := range rep.Issues {
			if i >= 20 {
				break
			}
			fmt.Fprintf(os.Stderr, "  - workspace=%d template=%d next=%d rule=%s: %s\n", iss.WorkspaceID, iss.TemplateID, iss.NextNumber, iss.Rule, iss.Detail)
		}
		return 1
	} else {
		slog.Info("号池一致性自检通过", "checkedTemplates", rep.Checked)
	}
	svc.SetConsistencyReport(rep)

	// Setup token (only when users table is empty).
	setupToken, err := svc.IssueSetupToken()
	if err != nil {
		slog.Error("检查初始化状态失败", "err", err)
		return 1
	}
	if setupToken != "" {
		urlStr := fmt.Sprintf("http://127.0.0.1:%d/setup?token=%s", cfg.Server.Port, setupToken)
		fmt.Printf("[setup] 系统尚未初始化，请在 10 分钟内访问：\n[setup] %s\n[setup] 该令牌仅可使用一次，重启服务后失效。\n", urlStr)
	}

	subFS, err := fs.Sub(embeddedDist, "dist")
	if err != nil {
		slog.Error("前端嵌入目录读取失败", "err", err)
		return 1
	}
	srvAPI := httpapi.New(svc, subFS)
	addr := fmt.Sprintf("%s:%d", cfg.Server.Host, cfg.Server.Port)
	writeTimeout := time.Duration(cfg.Server.WriteTimeoutSec) * time.Second
	if writeTimeout < 60*time.Second {
		writeTimeout = 60 * time.Second
	}
	httpServer := &http.Server{
		Addr:              addr,
		Handler:           srvAPI.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       time.Duration(cfg.Server.ReadTimeoutSec) * time.Second,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	bgCtx, stopBg := context.WithCancel(context.Background())
	defer stopBg()
	go svc.RunBackupScheduler(bgCtx)

	errCh := make(chan error, 1)
	go func() {
		slog.Info("HTTP 服务启动", "addr", addr, "version", version.Version, "seedEnabled", cfg.App.EnableSeed)
		err := httpServer.ListenAndServe()
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
			return
		}
		errCh <- nil
	}()

	sigCtx, stopSig := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSig()

	select {
	case err := <-errCh:
		if err != nil {
			slog.Error("HTTP 服务异常退出", "err", err)
			fmt.Fprintf(os.Stderr, "[FATAL] 服务启动失败（端口 %d 可能被占用）: %v\n", cfg.Server.Port, err)
			return 1
		}
		return 0
	case <-sigCtx.Done():
		slog.Info("收到退出信号，开始优雅关闭服务")
		shCtx, cancelSh := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancelSh()
		if err := httpServer.Shutdown(shCtx); err != nil {
			slog.Warn("HTTP 优雅关闭超时", "err", err)
			_ = httpServer.Close()
		}
		slog.Info("服务已安全退出")
		return 0
	}
}

func runInitAdmin(args []string) int {
	cfgPath, _, rest := extractFlag(args, "config")
	name, _, rest := extractFlag(rest, "name")
	disp, _, rest := extractFlag(rest, "display-name")
	if disp == "" {
		disp, _, rest = extractFlag(rest, "display")
	}
	pwd, _, rest := extractFlag(rest, "password")
	if name == "" || pwd == "" {
		fmt.Fprintln(os.Stderr, "用法: docnum-hub init-admin --name <登录名> --password '<密码>' [--display-name <显示名>] [--config <config.json>]")
		fmt.Fprintln(os.Stderr, "约束: 登录名 4–32 位字母/数字/下划线/点/中划线；密码长度 8–72 字节。")
		return 2
	}
	exeDir := config.ExecutableDir()
	if v := os.Getenv("DOCNUM_EXE_DIR"); v != "" {
		exeDir = v
	}
	cfg, err := config.Load(exeDir, cfgPath, config.Overrides{})
	if err != nil {
		fmt.Fprintf(os.Stderr, "[init-admin] 配置加载失败: %v\n", err)
		return 1
	}
	setupLogger("warn", "text")
	jwtKey, err := cfg.EnsureJWTSecret()
	if err != nil {
		fmt.Fprintf(os.Stderr, "[init-admin] 密钥初始化失败: %v\n", err)
		return 1
	}
	d, err := db.Open(cfg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[init-admin] 数据库打开失败: %v\n", err)
		return 1
	}
	defer d.Close()
	svc := service.New(cfg, d, jwtKey)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	u, ae := svc.InitAdminCLI(ctx, name, disp, pwd)
	if ae != nil {
		fmt.Fprintf(os.Stderr, "[init-admin] 创建失败: %s\n", ae.Message)
		return 1
	}
	fmt.Printf("[init-admin] 超级管理员创建成功: username=%s displayName=%s id=%d\n", u.Username, u.DisplayName, u.ID)
	return 0
}
