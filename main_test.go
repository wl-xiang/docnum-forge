package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

var (
	buildOnce sync.Once
	binPath   string
	buildErr  error
	buildLog  string
)

func buildTestBinary(t *testing.T) string {
	t.Helper()
	buildOnce.Do(func() {
		name := "docnum-hub"
		if runtime.GOOS == "windows" {
			name += ".exe"
		}
		tmp := os.TempDir()
		dir, err := os.MkdirTemp(tmp, "docnum-bin-test-")
		if err != nil {
			buildErr = err
			return
		}
		binPath = filepath.Join(dir, name)
		cmd := exec.Command("go", "build", "-o", binPath, ".")
		var buf bytes.Buffer
		cmd.Stdout = &buf
		cmd.Stderr = &buf
		err = cmd.Run()
		buildLog = buf.String()
		if err != nil {
			buildErr = fmt.Errorf("go build failed: %v: %s", err, buildLog)
		}
	})
	if buildErr != nil {
		t.Fatalf("buildTestBinary: %v", buildErr)
	}
	return binPath
}

func freeLocalPort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func waitHealth(port int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	client := &http.Client{Timeout: time.Second}
	for time.Now().Before(deadline) {
		resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/api/v1/health", port))
		if err == nil {
			_ = resp.Body.Close()
			return resp.StatusCode == 200
		}
		time.Sleep(120 * time.Millisecond)
	}
	return false
}

type runningProc struct {
	cmd    *exec.Cmd
	stdout *lockedBuffer
	stderr *lockedBuffer
	done   chan error
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func startHub(t *testing.T, binPath, exeDir string, extraArgs ...string) *runningProc {
	t.Helper()
	port := freeLocalPort(t)
	args := append([]string{"--host", "127.0.0.1", "--port", fmt.Sprint(port)}, extraArgs...)
	cmd := exec.Command(binPath, args...)
	cmd.Dir = exeDir
	cmd.Env = append(os.Environ(), "DOCNUM_EXE_DIR="+exeDir)
	so, se := &lockedBuffer{}, &lockedBuffer{}
	cmd.Stdout = so
	cmd.Stderr = se
	if err := cmd.Start(); err != nil {
		t.Fatalf("start docnum-hub failed: %v", err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	rp := &runningProc{cmd: cmd, stdout: so, stderr: se, done: done}
	// Store port via helper field
	t.Cleanup(func() { rp.stop() })
	return rp
}

func (rp *runningProc) port() int {
	// Extract port from args
	for i, a := range rp.cmd.Args {
		if a == "--port" && i+1 < len(rp.cmd.Args) {
			var p int
			_, _ = fmt.Sscanf(rp.cmd.Args[i+1], "%d", &p)
			return p
		}
	}
	return 0
}

func (rp *runningProc) stop() {
	if rp.cmd.Process != nil {
		_ = rp.cmd.Process.Kill()
	}
	select {
	case <-rp.done:
	case <-time.After(5 * time.Second):
	}
}

func TestMainBinarySetupTokenLifecycleAndConsistencyGate(t *testing.T) {
	bin := buildTestBinary(t)

	// 1. init-admin CLI on workDir1
	dir1 := t.TempDir()
	cmd := exec.Command(bin, "init-admin", "--name", "initadmin", "--password", "InitAdmin@123", "--display-name", "初始超管")
	cmd.Dir = dir1
	cmd.Env = append(os.Environ(), "DOCNUM_EXE_DIR="+dir1)
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "超级管理员创建成功") {
		t.Fatalf("init-admin failed: %v out=%s", err, string(out))
	}
	// config.json must be created next to exeDir with 0600 perms (or user-only ACL on Windows) and Data/jwt_secret.key created.
	if _, err := os.Stat(filepath.Join(dir1, "config.json")); err != nil {
		t.Fatalf("config.json not created next to executable dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir1, "Data", "jwt_secret.key")); err != nil {
		t.Fatalf("jwt_secret.key not created: %v", err)
	}

	// init-admin again when users exist -> fails (refuses to overwrite / unauthenticated creation)
	cmd2 := exec.Command(bin, "init-admin", "--name", "secondad", "--password", "InitAdmin@123")
	cmd2.Dir = dir1
	cmd2.Env = append(os.Environ(), "DOCNUM_EXE_DIR="+dir1)
	out2, err2 := cmd2.CombinedOutput()
	if err2 == nil {
		t.Fatalf("second init-admin on non-empty users must fail, got success: %s", string(out2))
	}

	// Start server on dir1 (already has user -> NO setup token printed), login with init-admin credentials.
	rp1 := startHub(t, bin, dir1)
	if !waitHealth(rp1.port(), 15*time.Second) {
		t.Fatalf("dir1 server failed health: stdout=%s stderr=%s", rp1.stdout.String(), rp1.stderr.String())
	}
	if strings.Contains(rp1.stdout.String(), "[setup]") {
		t.Fatalf("initialized system must not print setup token: %s", rp1.stdout.String())
	}
	client := &http.Client{Timeout: 3 * time.Second}
	loginResp, err := client.Post(fmt.Sprintf("http://127.0.0.1:%d/api/v1/auth/login", rp1.port()), "application/json",
		strings.NewReader(`{"username":"initadmin","password":"InitAdmin@123"}`))
	if err != nil {
		t.Fatal(err)
	}
	bodyBytes, _ := io.ReadAll(loginResp.Body)
	_ = loginResp.Body.Close()
	if loginResp.StatusCode != 200 || !bytes.Contains(bodyBytes, []byte(`"token"`)) {
		t.Fatalf("login with init-admin user failed: %d %s", loginResp.StatusCode, string(bodyBytes))
	}
	// Embedded index.html served for SPA route `/login`.
	spaResp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/login", rp1.port()))
	if err != nil {
		t.Fatal(err)
	}
	spaBody, _ := io.ReadAll(spaResp.Body)
	_ = spaResp.Body.Close()
	if spaResp.StatusCode != 200 || !bytes.Contains(spaBody, []byte("theme-init.js")) {
		t.Fatalf("embedded SPA not served properly: %d %s", spaResp.StatusCode, string(spaBody))
	}
	rp1.stop()

	// 2. Fresh dir2 -> startup prints exact 3 [setup] lines to stdout; restart invalidates first token.
	dir2 := t.TempDir()
	rp2 := startHub(t, bin, dir2)
	if !waitHealth(rp2.port(), 15*time.Second) {
		t.Fatalf("dir2 server failed health: stderr=%s", rp2.stderr.String())
	}
	pat := regexp.MustCompile(`\[setup\] 系统尚未初始化，请在 10 分钟内访问：\s*\[setup\] http://127\.0\.0\.1:(\d+)/setup\?token=([0-9a-f-]{36})\s*\[setup\] 该令牌仅可使用一次，重启服务后失效。`)
	m := pat.FindStringSubmatch(rp2.stdout.String())
	if m == nil {
		t.Fatalf("expected 3-line [setup] banner on stdout, got: %s", rp2.stdout.String())
	}
	tok1 := m[2]
	rp2.stop()

	// Restart dir2 -> fresh token printed, old token rejected.
	rp2b := startHub(t, bin, dir2)
	if !waitHealth(rp2b.port(), 15*time.Second) {
		t.Fatalf("dir2 restart failed health")
	}
	m2 := pat.FindStringSubmatch(rp2b.stdout.String())
	if m2 == nil || m2[2] == tok1 {
		t.Fatalf("restart must issue a NEW setup token and invalidate previous one")
	}
	// Old token rejected
	respOld, _ := client.Post(fmt.Sprintf("http://127.0.0.1:%d/api/v1/setup", rp2b.port()), "application/json",
		strings.NewReader(fmt.Sprintf(`{"token":%q,"username":"admin","displayName":"超管","password":"Admin@12345","confirmPassword":"Admin@12345"}`, tok1)))
	_ = respOld.Body.Close()
	if respOld.StatusCode == 200 {
		t.Fatal("old setup token still accepted after restart")
	}
	// New token accepted
	respNew, _ := client.Post(fmt.Sprintf("http://127.0.0.1:%d/api/v1/setup", rp2b.port()), "application/json",
		strings.NewReader(fmt.Sprintf(`{"token":%q,"username":"admin","displayName":"超管","password":"Admin@12345","confirmPassword":"Admin@12345"}`, m2[2])))
	_ = respNew.Body.Close()
	if respNew.StatusCode != 200 {
		t.Fatalf("new setup token rejected: %d", respNew.StatusCode)
	}
	rp2b.stop()

	// 3. Corrupt pool invariant (insert a document_number >= next_number) -> binary refuses to start (exit 1); --skip-consistency-check allows start with warning.
	// Create template+sequence via direct DB so consistency check has a pool to check.
	dbFile := filepath.Join(dir2, "Data", "docnum.db")
	rawDB, err := sql.Open("sqlite", dbFile)
	if err != nil {
		t.Fatal(err)
	}
	nowStr := time.Now().UTC().Format(time.RFC3339)
	_, err = rawDB.Exec(`INSERT INTO number_templates (id, workspace_id, name, blocks_json, sample, pad_width, max_number, status, created_by, created_at, updated_at)
		VALUES (999, 1, '自检测试模板', '[]', '测试', 0, 0, 'active', 1, ?, ?)`, nowStr, nowStr)
	if err != nil {
		t.Fatalf("insert template failed: %v", err)
	}
	_, err = rawDB.Exec(`INSERT INTO number_sequences (workspace_id, template_id, next_number) VALUES (1, 999, 5)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = rawDB.Exec(`INSERT INTO document_numbers (workspace_id, template_id, number, status, created_at) VALUES (1, 999, 10, 'allocated', ?)`, nowStr)
	if err != nil {
		t.Fatal(err)
	}
	_ = rawDB.Close()

	portBad := freeLocalPort(t)
	failCmd := exec.Command(bin, "--host", "127.0.0.1", "--port", fmt.Sprint(portBad))
	failCmd.Dir = dir2
	failCmd.Env = append(os.Environ(), "DOCNUM_EXE_DIR="+dir2)
	failOut, failErr := failCmd.CombinedOutput()
	exitCode := 0
	if failErr != nil {
		if ee, ok := failErr.(*exec.ExitError); ok {
			exitCode = ee.ExitCode()
		} else {
			exitCode = -1
		}
	}
	if exitCode != 1 || !strings.Contains(string(failOut), "号池一致性自检未通过") {
		t.Fatalf("corrupted pool must refuse startup with exit 1, got code=%d out=%s", exitCode, string(failOut))
	}
	t.Logf("Corrupted pool startup correctly refused (exit=1): %s", strings.TrimSpace(string(failOut)))

	// With --skip-consistency-check -> starts listening and /health reachable.
	skipProc := startHub(t, bin, dir2, "--skip-consistency-check")
	if !waitHealth(skipProc.port(), 15*time.Second) {
		t.Fatalf("--skip-consistency-check failed to start: stderr=%s", skipProc.stderr.String())
	}
	if !strings.Contains(skipProc.stderr.String(), "WARNING") {
		t.Fatalf("skip-consistency-check must print WARNING to stderr, got: %s", skipProc.stderr.String())
	}
	skipProc.stop()

	// Clean up build dir after tests.
	t.Cleanup(func() {
		if bin != "" {
			_ = os.RemoveAll(filepath.Dir(bin))
		}
	})
	_ = json.Valid
	_ = context.Background
}
