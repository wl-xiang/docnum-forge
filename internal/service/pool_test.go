package service_test

import (
	"context"
	"crypto/rand"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/config"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/service"
)

type testEnv struct {
	cfg   *config.Config
	d     *db.DB
	s     *service.Service
	ctx   context.Context
	admin *model.User
}

func newTestEnv(t *testing.T, enableSeed bool) *testEnv {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Default()
	cfg.ExeDir = dir
	cfg.Database.Path = filepath.Join(dir, "Data", "docnum.db")
	cfg.DataDir = filepath.Join(dir, "Data")
	cfg.JWTKeyPath = filepath.Join(cfg.DataDir, "jwt_secret.key")
	cfg.App.EnableSeed = enableSeed
	cfg.Database.BusyTimeoutMS = 15000
	cfg.Backup.Enabled = false
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	d, err := db.Open(cfg)
	if err != nil {
		t.Fatalf("db.Open failed: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	s := service.New(cfg, d, key)
	s.SetConsistencyReport(d.CheckConsistency(context.Background()))
	e := &testEnv{cfg: cfg, d: d, s: s, ctx: context.Background(), admin: nil}
	tok, err := s.IssueSetupToken()
	if err != nil || tok == "" {
		t.Fatalf("IssueSetupToken failed: tok=%q err=%v", tok, err)
	}
	res, ae := s.Setup(e.ctx, service.SetupInput{
		Token: tok, Username: "admin", DisplayName: "系统管理员",
		Password: "Admin@12345", ConfirmPass: "Admin@12345",
	})
	if ae != nil {
		t.Fatalf("Setup failed: %s", ae.Message)
	}
	e.admin = res.User
	return e
}

func (e *testEnv) makeUser(t *testing.T, username, name string, super bool) *model.User {
	t.Helper()
	u, ae := e.s.CreateUser(e.ctx, e.admin, service.CreateUserInput{
		Username: username, DisplayName: name, Password: "Passw0rd!123", IsSuperAdmin: super,
	})
	if ae != nil {
		t.Fatalf("CreateUser(%s) failed: %s", username, ae.Message)
	}
	return u
}

func (e *testEnv) makeWS(t *testing.T, name string) *model.Workspace {
	t.Helper()
	n := name
	ws, ae := e.s.CreateWorkspace(e.ctx, e.admin, service.WorkspaceInput{Name: &n})
	if ae != nil {
		t.Fatalf("CreateWorkspace(%s) failed: %s", name, ae.Message)
	}
	return ws
}

func (e *testEnv) addMember(t *testing.T, wsID int64, u *model.User, role string) {
	t.Helper()
	if _, ae := e.s.AddMember(e.ctx, e.admin, wsID, service.MemberInput{UserID: u.ID, Role: role}); ae != nil {
		t.Fatalf("AddMember failed: %s", ae.Message)
	}
}

func (e *testEnv) accessFor(t *testing.T, u *model.User, wsID int64) *model.WorkspaceAccess {
	t.Helper()
	acc, ae := e.s.ResolveWorkspaceAccess(e.ctx, u, wsID)
	if ae != nil {
		t.Fatalf("ResolveWorkspaceAccess failed: %s", ae.Message)
	}
	return acc
}

func (e *testEnv) makeTemplate(t *testing.T, access *model.WorkspaceAccess, name string) *model.Template {
	t.Helper()
	tpl, ae := e.s.CreateTemplate(e.ctx, e.admin, access, service.TemplateInput{
		Name:      name,
		Blocks:    []model.Block{{Type: "text", Value: "粤公〔"}, {Type: "year", Value: "2026"}, {Type: "text", Value: "〕"}, {Type: "number"}, {Type: "text", Value: "号"}},
		PadWidth:  0,
		MaxNumber: 0,
	})
	if ae != nil {
		t.Fatalf("CreateTemplate(%s) failed: %s", name, ae.Message)
	}
	return tpl
}

// assertInvariants verifies the §4.8.2 4 SQL checks plus consistency helper.
func assertInvariants(t *testing.T, e *testEnv, label string) {
	t.Helper()
	rep := e.d.CheckConsistency(context.Background())
	if !rep.OK {
		t.Fatalf("invariants failed (%s): %s %+v", label, rep.Error(), rep.Issues)
	}
	// Run the 4 literal §4.8.2 SQL statements against every pool and require 0 anomalies.
	rows, err := e.d.Read.QueryContext(context.Background(), `
		SELECT ws, tpl, next,
			(SELECT COUNT(*) FROM document_numbers WHERE workspace_id=ws AND template_id=tpl AND number >= next),
			(SELECT COUNT(*) FROM document_numbers WHERE workspace_id=ws AND template_id=tpl AND number < next AND status NOT IN ('available','reserved','allocated')),
			(SELECT COUNT(*) FROM document_numbers WHERE workspace_id=ws AND template_id=tpl AND status='available' AND number >= next),
			(SELECT COUNT(*) FROM document_numbers WHERE workspace_id=ws AND template_id=tpl) - (next - 1)
		FROM (
			SELECT COALESCE(ns.workspace_id, nt.workspace_id, dn.workspace_id) AS ws,
				   COALESCE(ns.template_id, nt.id, dn.template_id) AS tpl,
				   COALESCE(ns.next_number, 1) AS next
			FROM number_templates nt
			LEFT JOIN number_sequences ns ON ns.template_id = nt.id AND ns.workspace_id = nt.workspace_id
			LEFT JOIN (SELECT DISTINCT workspace_id, template_id FROM document_numbers) dn ON dn.template_id = nt.id AND dn.workspace_id = nt.workspace_id
		)`)
	if err != nil {
		t.Fatalf("invariant SQL failed: %v", err)
	}
	defer rows.Close()
	for rows.Next() {
		var ws, tpl, next int64
		var c1, c2, c3, c4 int64
		if err := rows.Scan(&ws, &tpl, &next, &c1, &c2, &c3, &c4); err != nil {
			t.Fatalf("scan invariant row: %v", err)
		}
		if c1 != 0 || c2 != 0 || c3 != 0 || c4 != 0 {
			t.Fatalf("§4.8.2 invariant SQL non-zero (%s): ws=%d tpl=%d next=%d c1=%d c2=%d c3=%d c4=%d", label, ws, tpl, next, c1, c2, c3, c4)
		}
	}
}

func percentile(durs []time.Duration, p float64) time.Duration {
	if len(durs) == 0 {
		return 0
	}
	s := append([]time.Duration(nil), durs...)
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
	idx := int(float64(len(s)-1) * p)
	return s[idx]
}

func TestT1_Concurrent30AllSuccessZeroDuplicate(t *testing.T) {
	e := newTestEnv(t, false)
	access := e.accessFor(t, e.admin, e.makeWS(t, "办公室").ID)
	tpl := e.makeTemplate(t, access, "粤公〔2026〕★号")

	const n = 30
	var wg sync.WaitGroup
	durs := make([]time.Duration, n)
	results := make([]*model.Application, n)
	errs := make([]string, n)

	startAll := time.Now()
	startBarrier := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-startBarrier
			st := time.Now()
			app, ae := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{
				TemplateID: tpl.ID, Title: fmt.Sprintf("并发测试公文标题 %d", i+1), Remark: "",
			}, fmt.Sprintf("t1-key-%d", i))
			durs[i] = time.Since(st)
			if ae != nil {
				errs[i] = ae.Message
				return
			}
			results[i] = app
		}(i)
	}
	close(startBarrier)
	wg.Wait()
	totalElapsed := time.Since(startAll)

	seen := map[int64]bool{}
	for i := 0; i < n; i++ {
		if errs[i] != "" {
			t.Fatalf("goroutine %d failed: %s", i, errs[i])
		}
		if seen[results[i].Number] {
			t.Fatalf("duplicate number %d", results[i].Number)
		}
		seen[results[i].Number] = true
		if results[i].Display != fmt.Sprintf("粤公〔2026〕%d号", results[i].Number) {
			t.Fatalf("unexpected display %q for number %d", results[i].Display, results[i].Number)
		}
	}
	p99 := percentile(durs, 0.99)
	t.Logf("T1 30并发: total=%v p50=%v p99=%v max=%v", totalElapsed, percentile(durs, 0.50), p99, percentile(durs, 1))
	if p99 > 200*time.Millisecond {
		t.Errorf("T1 p99 = %v, expected <= 200ms", p99)
	}
	if totalElapsed > time.Second {
		t.Errorf("T1 total elapsed = %v, expected <= 1s", totalElapsed)
	}

	// Verify pool state: 30 reserved
	st, _, ae := e.s.PoolStats(e.ctx, access, tpl.ID)
	if ae != nil {
		t.Fatalf("PoolStats failed: %s", ae.Message)
	}
	if st.ReservedCount != 30 || st.AllocatedCount != 0 || st.AvailableCount != 0 || st.NextNumber != 31 {
		t.Fatalf("unexpected pool stats after T1: %+v", st)
	}
	assertInvariants(t, e, "T1")
}

func TestT2_Concurrent100(t *testing.T) {
	e := newTestEnv(t, false)
	access := e.accessFor(t, e.admin, e.makeWS(t, "办公室").ID)
	tpl := e.makeTemplate(t, access, "粤公〔2026〕★号")

	const n = 100
	var wg sync.WaitGroup
	durs := make([]time.Duration, n)
	results := make([]*model.Application, n)
	errs := make([]string, n)
	barrier := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-barrier
			st := time.Now()
			app, ae := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{
				TemplateID: tpl.ID, Title: fmt.Sprintf("百并发测试标题 %d", i+1),
			}, fmt.Sprintf("t2-key-%d", i))
			durs[i] = time.Since(st)
			if ae != nil {
				errs[i] = ae.Message
				return
			}
			results[i] = app
		}(i)
	}
	close(barrier)
	wg.Wait()

	seen := map[int64]bool{}
	for i := 0; i < n; i++ {
		if errs[i] != "" {
			t.Fatalf("goroutine %d failed: %s", i, errs[i])
		}
		if seen[results[i].Number] {
			t.Fatalf("duplicate number %d", results[i].Number)
		}
		seen[results[i].Number] = true
	}
	p99 := percentile(durs, 0.99)
	t.Logf("T2 100并发: p50=%v p99=%v", percentile(durs, 0.5), p99)
	if p99 > 800*time.Millisecond {
		t.Errorf("T2 p99 = %v > 800ms", p99)
	}
	st, _, _ := e.s.PoolStats(e.ctx, access, tpl.ID)
	if st.ReservedCount != 100 || st.NextNumber != 101 {
		t.Fatalf("T2 pool stats mismatch: %+v", st)
	}
	assertInvariants(t, e, "T2")
}

func TestT3_ReturnPoolMinOrder(t *testing.T) {
	e := newTestEnv(t, false)
	u := e.makeUser(t, "zhangsan", "张三", false)
	ws := e.makeWS(t, "办公室")
	e.addMember(t, ws.ID, u, model.RoleMember)
	uAccess := e.accessFor(t, u, ws.ID)
	adminAccess := e.accessFor(t, e.admin, ws.ID)
	tpl := e.makeTemplate(t, adminAccess, "粤公〔2026〕★号")

	// Allocate 1..100, approve some to make them allocated, then return 3 (cancel), 17 (reject), 42 (void after approve).
	apps := make(map[int64]*model.Application, 100)
	for i := 1; i <= 100; i++ {
		app, ae := e.s.Apply(e.ctx, u, uAccess, service.ApplyInput{TemplateID: tpl.ID, Title: fmt.Sprintf("标题 %d", i)}, fmt.Sprintf("t3-%d", i))
		if ae != nil {
			t.Fatalf("apply %d failed: %s", i, ae.Message)
		}
		apps[app.Number] = app
	}
	// Approve 42 then void so 42 becomes available from allocated state (§4.7).
	if _, ae := e.s.ApproveApplication(e.ctx, e.admin, adminAccess, apps[42].ID, "同意"); ae != nil {
		t.Fatalf("approve 42 failed: %s", ae.Message)
	}
	if _, ae := e.s.VoidApplication(e.ctx, e.admin, adminAccess, apps[42].ID, "公文收回作废"); ae != nil {
		t.Fatalf("void 42 failed: %s", ae.Message)
	}
	if _, ae := e.s.CancelApplication(e.ctx, u, uAccess, apps[3].ID); ae != nil {
		t.Fatalf("cancel 3 failed: %s", ae.Message)
	}
	if _, ae := e.s.RejectApplication(e.ctx, e.admin, adminAccess, apps[17].ID, "材料不全"); ae != nil {
		t.Fatalf("reject 17 failed: %s", ae.Message)
	}

	st, _, _ := e.s.PoolStats(e.ctx, adminAccess, tpl.ID)
	if st.AvailableCount != 3 || st.AvailableNumbers[0] != 3 || st.AvailableNumbers[1] != 17 || st.AvailableNumbers[2] != 42 || st.NextNumber != 101 {
		t.Fatalf("pool available state mismatch: %+v", st)
	}

	// Next 3 takes must return 3, 17, 42 in that exact order (min available first), cursor unchanged.
	want := []int64{3, 17, 42}
	for i, w := range want {
		app, ae := e.s.Apply(e.ctx, u, uAccess, service.ApplyInput{TemplateID: tpl.ID, Title: fmt.Sprintf("补发申请 %d", i+1)}, fmt.Sprintf("t3-retake-%d", i))
		if ae != nil {
			t.Fatalf("retake %d failed: %s", i, ae.Message)
		}
		if app.Number != w {
			t.Fatalf("retake %d got number %d, want %d", i, app.Number, w)
		}
	}
	st, _, _ = e.s.PoolStats(e.ctx, adminAccess, tpl.ID)
	if st.AvailableCount != 0 || st.NextNumber != 101 || st.ReservedCount != 100 {
		t.Fatalf("pool after retaking returned numbers mismatch: %+v", st)
	}
	assertInvariants(t, e, "T3")
}

func TestT4_TakeAndPoolMixed1000(t *testing.T) {
	e := newTestEnv(t, false)
	users := []*model.User{e.admin}
	access := e.accessFor(t, e.admin, e.makeWS(t, "办公室").ID)
	for i := 0; i < 5; i++ {
		u := e.makeUser(t, fmt.Sprintf("user%02d", i+1), fmt.Sprintf("用户%d", i+1), false)
		e.addMember(t, access.Workspace.ID, u, model.RoleMember)
		users = append(users, u)
	}
	tpl := e.makeTemplate(t, access, "粤公〔2026〕★号")

	// Phase A: sequential deterministic 1000 mixed operations with exact status transitions.
	var pending []*model.Application
	var approved []*model.Application
	statusCounter := 0
	_ = statusCounter
	for step := 0; step < 1000; step++ {
		op := step % 10
		switch {
		case op < 4 || len(pending) == 0:
			u := users[step%len(users)]
			app, ae := e.s.Apply(e.ctx, u, e.accessFor(t, u, access.Workspace.ID), service.ApplyInput{
				TemplateID: tpl.ID, Title: fmt.Sprintf("混合压测标题 #%d", step),
			}, fmt.Sprintf("t4-a-%d", step))
			if ae != nil {
				t.Fatalf("step %d apply failed: %s", step, ae.Message)
			}
			pending = append(pending, app)
		case op == 4 || op == 5:
			idx := step % len(pending)
			victim := pending[idx]
			actor := e.admin
			acc := e.accessFor(t, actor, access.Workspace.ID)
			if _, ae := e.s.ApproveApplication(e.ctx, actor, acc, victim.ID, "同意"); ae != nil {
				t.Fatalf("step %d approve failed: %s", step, ae.Message)
			}
			approved = append(approved, victim)
			pending = append(pending[:idx], pending[idx+1:]...)
		case op == 6:
			idx := step % len(pending)
			victim := pending[idx]
			u := e.admin
			if victim.ApplicantID != nil {
				for _, cu := range users {
					if cu.ID == *victim.ApplicantID {
						u = cu
						break
					}
				}
			}
			if _, ae := e.s.CancelApplication(e.ctx, u, e.accessFor(t, u, access.Workspace.ID), victim.ID); ae != nil {
				t.Fatalf("step %d cancel failed: %s", step, ae.Message)
			}
			pending = append(pending[:idx], pending[idx+1:]...)
		case op == 7:
			idx := step % len(pending)
			victim := pending[idx]
			if _, ae := e.s.RejectApplication(e.ctx, e.admin, access, victim.ID, "材料不齐退回"); ae != nil {
				t.Fatalf("step %d reject failed: %s", step, ae.Message)
			}
			pending = append(pending[:idx], pending[idx+1:]...)
		default:
			if len(approved) > 0 {
				idx := step % len(approved)
				victim := approved[idx]
				if _, ae := e.s.VoidApplication(e.ctx, e.admin, access, victim.ID, "发文撤回作废"); ae != nil {
					t.Fatalf("step %d void failed: %s", step, ae.Message)
				}
				approved = append(approved[:idx], approved[idx+1:]...)
			}
		}
		if step%100 == 99 {
			assertInvariants(t, e, fmt.Sprintf("T4-phaseA-step-%d", step+1))
		}
	}
	assertInvariants(t, e, "T4-phaseA-final")

	// Phase B: concurrent mixed operations (8 workers x 50 ops = 400 extra concurrent ops).
	var wg sync.WaitGroup
	for w := 0; w < 8; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			workerUser := users[w%len(users)]
			wAccess := e.accessFor(t, workerUser, access.Workspace.ID)
			var localPending []int64
			for k := 0; k < 50; k++ {
				if k%3 == 0 || len(localPending) == 0 {
					app, ae := e.s.Apply(e.ctx, workerUser, wAccess, service.ApplyInput{
						TemplateID: tpl.ID, Title: fmt.Sprintf("并发混合标题 W%d-%d", w, k),
					}, fmt.Sprintf("t4-b-%d-%d", w, k))
					if ae == nil {
						localPending = append(localPending, app.ID)
					}
				} else {
					id := localPending[0]
					localPending = localPending[1:]
					// Try approve, reject or cancel concurrently; 409 conflicts from another state transition are expected & safe.
					_, _ = e.s.ApproveApplication(e.ctx, e.admin, access, id, "并发审核")
					_, _ = e.s.RejectApplication(e.ctx, e.admin, access, id, "并发驳回")
				}
			}
		}(w)
	}
	wg.Wait()

	st, _, _ := e.s.PoolStats(e.ctx, access, tpl.ID)
	t.Logf("T4 final pool stats: next=%d allocated=%d reserved=%d available=%d", st.NextNumber, st.AllocatedCount, st.ReservedCount, st.AvailableCount)
	if st.AllocatedCount+st.ReservedCount+st.AvailableCount != st.NextNumber-1 {
		t.Fatalf("T4 sum invariant violated: %+v", st)
	}
	assertInvariants(t, e, "T4-final")
}

// TestCrashHelperProcess is not a test itself; it runs when spawned as a child process for T7.
func TestCrashHelperProcess(t *testing.T) {
	if os.Getenv("DOCNUM_CRASH_HELPER") != "1" {
		return
	}
	dir := os.Getenv("DOCNUM_CRASH_DIR")
	cfg := config.Default()
	cfg.ExeDir = dir
	cfg.Database.Path = filepath.Join(dir, "Data", "docnum.db")
	cfg.DataDir = filepath.Join(dir, "Data")
	cfg.JWTKeyPath = filepath.Join(cfg.DataDir, "jwt.key")
	d, err := db.Open(cfg)
	if err != nil {
		panic(err)
	}
	defer d.Close()
	s := service.New(cfg, d, make([]byte, 32))
	tok, _ := s.IssueSetupToken()
	ctx := context.Background()
	res, ae := s.Setup(ctx, service.SetupInput{Token: tok, Username: "crashadmin", DisplayName: "崩溃测试", Password: "Crash@12345", ConfirmPass: "Crash@12345"})
	if ae != nil {
		panic(ae.Message)
	}
	admin := res.User
	wsName := "崩溃测试工作区"
	ws, ae := s.CreateWorkspace(ctx, admin, service.WorkspaceInput{Name: &wsName})
	if ae != nil {
		panic(ae.Message)
	}
	acc := &model.WorkspaceAccess{Workspace: *ws, Role: model.RoleSuperAdmin, IsAdmin: true}
	tpl, ae := s.CreateTemplate(ctx, admin, acc, service.TemplateInput{
		Name:   "粤公〔2026〕★号",
		Blocks: []model.Block{{Type: "text", Value: "粤公〔"}, {Type: "year", Value: "2026"}, {Type: "text", Value: "〕"}, {Type: "number"}, {Type: "text", Value: "号"}},
	})
	if ae != nil {
		panic(ae.Message)
	}
	// Commit 20 baseline applications before signaling READY.
	for i := 0; i < 20; i++ {
		if _, ae := s.Apply(ctx, admin, acc, service.ApplyInput{TemplateID: tpl.ID, Title: fmt.Sprintf("基线申请 %d", i+1)}, fmt.Sprintf("crash-base-%d", i)); ae != nil {
			panic(ae.Message)
		}
	}
	fmt.Println("CRASH_HELPER_READY")
	// Now churn write transactions continuously until parent kills this process hard.
	var counter int
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for {
				n := counter
				_, _ = s.Apply(context.Background(), admin, acc, service.ApplyInput{
					TemplateID: tpl.ID, Title: fmt.Sprintf("崩溃窗口申请 %d-%d", g, n),
				}, fmt.Sprintf("crash-churn-%d-%d-%d", g, n, time.Now().UnixNano()))
			}
		}(g)
	}
	wg.Wait()
	os.Exit(0)
}

func TestT7_Kill9RestartRecovery(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping process kill test in short mode")
	}
	dir := t.TempDir()
	cmd := exec.Command(os.Args[0], "-test.run=TestCrashHelperProcess", "-test.v")
	cmd.Env = append(os.Environ(), "DOCNUM_CRASH_HELPER=1", "DOCNUM_CRASH_DIR="+dir)
	cmd.Dir = dir
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatalf("StdoutPipe: %v", err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatalf("start helper process: %v", err)
	}

	ready := make(chan bool, 1)
	go func() {
		buf := make([]byte, 4096)
		accStr := ""
		for {
			n, err := stdout.Read(buf)
			if n > 0 {
				accStr += string(buf[:n])
				if strings.Contains(accStr, "CRASH_HELPER_READY") {
					ready <- true
					// Drain remaining output so child doesn't block on pipe.
					for {
						_, e2 := stdout.Read(buf)
						if e2 != nil {
							return
						}
					}
				}
			}
			if err != nil {
				ready <- false
				return
			}
		}
	}()

	select {
	case ok := <-ready:
		if !ok {
			_ = cmd.Process.Kill()
			t.Fatal("crash helper exited before READY")
		}
	case <-time.After(25 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatal("timeout waiting for crash helper READY")
	}

	// Let it run mid-transaction for ~450ms then hard-kill (SIGKILL equivalent on Windows).
	time.Sleep(450 * time.Millisecond)
	if err := cmd.Process.Kill(); err != nil {
		t.Fatalf("Process.Kill failed: %v", err)
	}
	_ = cmd.Wait()

	// Reopen database and verify startup consistency check.
	cfg := config.Default()
	cfg.ExeDir = dir
	cfg.Database.Path = filepath.Join(dir, "Data", "docnum.db")
	cfg.DataDir = filepath.Join(dir, "Data")
	d, err := db.Open(cfg)
	if err != nil {
		t.Fatalf("reopen db after kill failed: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	rep := d.CheckConsistency(context.Background())
	if !rep.OK {
		t.Fatalf("startup consistency check failed after kill -9: %s", rep.Error())
	}

	// Count committed baseline applications (at least 20 must still be there — committed before READY).
	var committedApps int
	var distinctActiveNums int
	if err := d.Read.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM applications WHERE title LIKE '基线申请 %'`).Scan(&committedApps); err != nil {
		t.Fatal(err)
	}
	if committedApps < 20 {
		t.Fatalf("committed applications lost after kill: got %d < 20", committedApps)
	}
	if err := d.Read.QueryRowContext(context.Background(), `SELECT COUNT(DISTINCT number) FROM applications WHERE status IN ('pending','approved')`).Scan(&distinctActiveNums); err != nil {
		t.Fatal(err)
	}
	var activeApps int
	if err := d.Read.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM applications WHERE status IN ('pending','approved')`).Scan(&activeApps); err != nil {
		t.Fatal(err)
	}
	if distinctActiveNums != activeApps {
		t.Fatalf("active applications have duplicate numbers after crash: distinct=%d total=%d", distinctActiveNums, activeApps)
	}
	t.Logf("T7 kill -9 recovery: committedBaseline=%d, totalActive=%d, invariantOK=true", committedApps, activeApps)
	_ = d.Close()
}

func TestT5_HistoryImport1000WithConcurrentApply(t *testing.T) {
	e := newTestEnv(t, false)
	access := e.accessFor(t, e.admin, e.makeWS(t, "办公室").ID)
	tpl := e.makeTemplate(t, access, "粤公〔2026〕★号")

	// Pre-issue 20 online numbers so nextNumber = 21.
	for i := 0; i < 20; i++ {
		if _, ae := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: fmt.Sprintf("先占号 %d", i+1)}, fmt.Sprintf("t5-pre-%d", i)); ae != nil {
			t.Fatalf("pre apply failed: %s", ae.Message)
		}
	}

	// Build a 1000-row xlsx using sequence 1001..2000.
	xlsxBytes := buildHistoryXLSX(t, tpl.Name, tpl.Blocks, tpl.PadWidth, 1001, 2000, func(seq int) []string {
		return []string{strconv.Itoa(seq), model.RenderBlocks(tpl.Blocks, int64(seq), tpl.PadWidth), fmt.Sprintf("历史公文标题 %d", seq), "张三", "", "2025-12-01 09:30:00", "2025-12-02 10:00:00"}
	})
	preview, ae := e.s.PreviewHistoryImport(e.ctx, e.admin, access, tpl.ID, strings.NewReader(string(xlsxBytes)))
	if ae != nil {
		t.Fatalf("PreviewHistoryImport failed: %s", ae.Message)
	}
	if preview.PassCount != 1000 || preview.ValidCount != 1000 {
		t.Fatalf("preview counts mismatch: %+v", preview)
	}

	var commitRes *model.HistoryImportCommitResult
	var commitAE *model.AppError
	importDone := make(chan struct{})
	go func() {
		defer close(importDone)
		commitRes, commitAE = e.s.CommitHistoryImport(e.ctx, e.admin, access, tpl.ID, preview.Token, false)
	}()

	// Concurrent online applications during history import.
	var wg sync.WaitGroup
	onlineNums := make([]int64, 80)
	onlineErrs := make([]string, 80)
	for i := 0; i < 80; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			app, ae := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{
				TemplateID: tpl.ID, Title: fmt.Sprintf("导入期间并发取号 %d", i+1),
			}, fmt.Sprintf("t5-online-%d", i))
			if ae != nil {
				onlineErrs[i] = ae.Message
				return
			}
			onlineNums[i] = app.Number
		}(i)
	}
	wg.Wait()
	<-importDone

	if commitAE != nil {
		t.Fatalf("history commit failed: %s", commitAE.Message)
	}
	if commitRes.ImportedCount != 1000 {
		t.Fatalf("expected 1000 imported rows, got %d (failures=%v)", commitRes.ImportedCount, commitRes.Failures[:min3(5, len(commitRes.Failures))])
	}
	seen := map[int64]bool{}
	for i, n := range onlineNums {
		if onlineErrs[i] != "" {
			t.Fatalf("online apply %d failed: %s", i, onlineErrs[i])
		}
		if n >= 1001 && n <= 2000 {
			t.Fatalf("online apply received historical imported number %d (must never issue allocated historical numbers)", n)
		}
		if seen[n] {
			t.Fatalf("duplicate online number %d", n)
		}
		seen[n] = true
	}

	st, _, _ := e.s.PoolStats(e.ctx, access, tpl.ID)
	// Cursor after concurrent online apply + history import must be >= maxSeq+1 = 2001 and monotonic (never < cursorBefore=21).
	expectedNext := int64(2001)
	if st.NextNumber < expectedNext || st.NextNumber > expectedNext+80 {
		t.Fatalf("cursor mismatch: got %d, want in [2001, 2081] (stats=%+v)", st.NextNumber, st)
	}
	assertInvariants(t, e, "T5")

	// Importing an already imported number must be rejected (not overwrite).
	dupBytes := buildHistoryXLSX(t, tpl.Name, tpl.Blocks, tpl.PadWidth, 1001, 1002, func(seq int) []string {
		return []string{strconv.Itoa(seq), "", "试图覆盖历史号", "李四", "", "2025-12-01", "2025-12-02"}
	})
	p2, ae := e.s.PreviewHistoryImport(e.ctx, e.admin, access, tpl.ID, strings.NewReader(string(dupBytes)))
	if ae != nil {
		t.Fatalf("second preview failed: %s", ae.Message)
	}
	for _, r := range p2.Rows {
		if r.Result != "fail" || !strings.Contains(r.Message, "序号已被占用") {
			t.Fatalf("expected 序号已被占用 for imported seq, got result=%s msg=%s", r.Result, r.Message)
		}
	}
}

func min3(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func TestT6_SameIdempotencyKey10Concurrent(t *testing.T) {
	e := newTestEnv(t, false)
	access := e.accessFor(t, e.admin, e.makeWS(t, "办公室").ID)
	tpl := e.makeTemplate(t, access, "粤公〔2026〕★号")

	const n = 10
	var wg sync.WaitGroup
	apps := make([]*model.Application, n)
	errs := make([]*model.AppError, n)
	barrier := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-barrier
			apps[i], errs[i] = e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{
				TemplateID: tpl.ID, Title: "重复点击幂等性测试公文", Remark: "急件",
			}, "same-idempotency-key-abcdef")
		}(i)
	}
	close(barrier)
	wg.Wait()

	for i := 0; i < n; i++ {
		if errs[i] != nil {
			t.Fatalf("request %d failed: %s", i, errs[i].Message)
		}
	}
	replayedCount := 0
	firstID := apps[0].ID
	firstNum := apps[0].Number
	for i := 0; i < n; i++ {
		if apps[i].ID != firstID || apps[i].Number != firstNum {
			t.Fatalf("replay returned different application: idx=%d got id=%d num=%d, want id=%d num=%d", i, apps[i].ID, apps[i].Number, firstID, firstNum)
		}
		if apps[i].Replayed {
			replayedCount++
		}
	}
	if replayedCount != n-1 {
		t.Fatalf("expected %d replayed responses, got %d", n-1, replayedCount)
	}
	st, _, _ := e.s.PoolStats(e.ctx, access, tpl.ID)
	if st.ReservedCount != 1 || st.NextNumber != 2 {
		t.Fatalf("idempotent replay reserved more than 1 number: %+v", st)
	}
	assertInvariants(t, e, "T6")
}

func TestT8_ReviewAfterCancelReturns409(t *testing.T) {
	e := newTestEnv(t, false)
	u := e.makeUser(t, "lisi", "李四", false)
	ws := e.makeWS(t, "办公室")
	e.addMember(t, ws.ID, u, model.RoleMember)
	uAccess := e.accessFor(t, u, ws.ID)
	adminAccess := e.accessFor(t, e.admin, ws.ID)
	tpl := e.makeTemplate(t, adminAccess, "粤公〔2026〕★号")

	app, ae := e.s.Apply(e.ctx, u, uAccess, service.ApplyInput{TemplateID: tpl.ID, Title: "待撤销的公文申请"}, "t8-1")
	if ae != nil {
		t.Fatal(ae.Message)
	}
	if _, ae := e.s.CancelApplication(e.ctx, u, uAccess, app.ID); ae != nil {
		t.Fatal(ae.Message)
	}
	// Approve after cancel -> 409 and pool stays available (not accidentally allocated).
	_, ae = e.s.ApproveApplication(e.ctx, e.admin, adminAccess, app.ID, "同意")
	if ae == nil || ae.Status != 409 {
		t.Fatalf("expected 409 on approving cancelled application, got %+v", ae)
	}
	// Reject after cancel -> 409 too.
	_, ae = e.s.RejectApplication(e.ctx, e.admin, adminAccess, app.ID, "驳回")
	if ae == nil || ae.Status != 409 {
		t.Fatalf("expected 409 on rejecting cancelled application, got %+v", ae)
	}
	// Double cancel -> 409.
	if _, ae := e.s.CancelApplication(e.ctx, u, uAccess, app.ID); ae == nil || ae.Status != 409 {
		t.Fatalf("expected 409 on double cancel, got %+v", ae)
	}
	st, _, _ := e.s.PoolStats(e.ctx, adminAccess, tpl.ID)
	if st.AvailableCount != 1 || st.AvailableNumbers[0] != app.Number || st.AllocatedCount != 0 {
		t.Fatalf("pool state after rejected transitions wrong: %+v", st)
	}
	// Reapplying reuses that exact returned number.
	next, ae := e.s.Apply(e.ctx, u, uAccess, service.ApplyInput{TemplateID: tpl.ID, Title: "重新申请"}, "t8-2")
	if ae != nil || next.Number != app.Number {
		t.Fatalf("expected to reuse returned number %d, got %+v ae=%v", app.Number, next, ae)
	}
	assertInvariants(t, e, "T8")
}

func TestT9_ArchiveWithPendingRejected(t *testing.T) {
	e := newTestEnv(t, false)
	ws := e.makeWS(t, "办公室")
	access := e.accessFor(t, e.admin, ws.ID)
	tpl := e.makeTemplate(t, access, "粤公〔2026〕★号")

	a1, _ := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: "第一条待审"}, "t9-1")
	_, _ = e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: "第二条待审"}, "t9-2")

	_, ae := e.s.ArchiveTemplate(e.ctx, e.admin, access, tpl.ID)
	if ae == nil || ae.Status != 409 || !strings.Contains(ae.Message, "2") {
		t.Fatalf("expected archive rejection mentioning 2 pending, got %+v", ae)
	}
	if _, ae := e.s.CancelApplication(e.ctx, e.admin, access, a1.ID); ae != nil {
		t.Fatal(ae.Message)
	}
	_, ae = e.s.ArchiveTemplate(e.ctx, e.admin, access, tpl.ID)
	if ae == nil || ae.Status != 409 || !strings.Contains(ae.Message, "1") {
		t.Fatalf("expected archive rejection mentioning 1 pending, got %+v", ae)
	}
	assertInvariants(t, e, "T9-before-archive")

	// Cancel remaining pending then archive succeeds; apply/history import/update rejected; unarchive restores.
	appsPage, _ := e.s.ListApplications(e.ctx, e.admin, access, service.AppListQuery{Status: "pending", Page: 1, PageSize: 10})
	for _, a := range appsPage.Items {
		_, _ = e.s.CancelApplication(e.ctx, e.admin, access, a.ID)
	}
	arch, ae := e.s.ArchiveTemplate(e.ctx, e.admin, access, tpl.ID)
	if ae != nil || arch.Status != model.TemplateArchived {
		t.Fatalf("expected archive success after clearing pending, got %+v ae=%v", arch, ae)
	}
	if _, ae := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: "归档后申请"}, "t9-after-arch"); ae == nil || ae.Status != 409 {
		t.Fatalf("archived template must reject apply with 409, got %+v", ae)
	}
	// Historical import on archived template must be rejected as whole order.
	xb := buildHistoryXLSX(t, tpl.Name, tpl.Blocks, tpl.PadWidth, 1, 1, func(seq int) []string {
		return []string{"1", "", "归档导入", "张三", "", "2026-01-01", "2026-01-02"}
	})
	if _, ae := e.s.PreviewHistoryImport(e.ctx, e.admin, access, tpl.ID, strings.NewReader(string(xb))); ae == nil || ae.Status != 409 || !strings.Contains(ae.Message, "取消归档") {
		t.Fatalf("archived template history import must be rejected with 取消归档 hint, got %+v", ae)
	}
	if _, ae := e.s.UnarchiveTemplate(e.ctx, e.admin, access, tpl.ID); ae != nil {
		t.Fatalf("unarchive failed: %s", ae.Message)
	}
	if _, ae := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: "取消归档后申请"}, "t9-after-unarch"); ae != nil {
		t.Fatalf("apply after unarchive should succeed: %s", ae.Message)
	}
	assertInvariants(t, e, "T9-end")
}

func TestT10_CrossWorkspaceIsolation(t *testing.T) {
	e := newTestEnv(t, false)
	wsA := e.makeWS(t, "甲工作区")
	wsB := e.makeWS(t, "乙工作区")
	userA := e.makeUser(t, "user_a01", "甲用户", false)
	userA2 := e.makeUser(t, "user_a02", "甲同事", false)
	wsBAdmin := e.makeUser(t, "admin_b", "乙管理员", false)
	e.addMember(t, wsA.ID, userA, model.RoleMember)
	e.addMember(t, wsA.ID, userA2, model.RoleMember)
	e.addMember(t, wsB.ID, wsBAdmin, model.RoleWorkspaceAdmin)

	// Non-member resolving wsB -> 403 (even if wsB existed) / superadmin unknown -> 404.
	_, ae := e.s.ResolveWorkspaceAccess(e.ctx, userA, wsB.ID)
	if ae == nil || ae.Status != 403 {
		t.Fatalf("non-member workspace access must be 403, got %+v", ae)
	}
	_, ae = e.s.ResolveWorkspaceAccess(e.ctx, userA, 999999)
	if ae == nil || ae.Status != 403 {
		t.Fatalf("non-member access to non-existent workspace must be 403 (no existence leak), got %+v", ae)
	}
	_, ae = e.s.ResolveWorkspaceAccess(e.ctx, e.admin, 999999)
	if ae == nil || ae.Status != 404 {
		t.Fatalf("super admin access to non-existent workspace must be 404, got %+v", ae)
	}

	accessA := e.accessFor(t, userA, wsA.ID)
	tplA := e.makeTemplate(t, e.accessFor(t, e.admin, wsA.ID), "粤公〔2026〕★号")
	appA, _ := e.s.Apply(e.ctx, userA, accessA, service.ApplyInput{TemplateID: tplA.ID, Title: "甲用户的申请"}, "t10-a1")

	// Colleague in same workspace but non-admin cannot read/cancel userA's application -> 404.
	accessA2 := e.accessFor(t, userA2, wsA.ID)
	if _, ae := e.s.GetApplication(e.ctx, userA2, accessA2, appA.ID); ae == nil || ae.Status != 404 {
		t.Fatalf("colleague must get 404 viewing someone else's application, got %+v", ae)
	}
	if _, ae := e.s.CancelApplication(e.ctx, userA2, accessA2, appA.ID); ae == nil || ae.Status != 404 {
		t.Fatalf("colleague must get 404 cancelling someone else's application, got %+v", ae)
	}

	// wsB admin trying to read/cancel appA using wsB access -> 404 (workspace scoping).
	accessB := e.accessFor(t, wsBAdmin, wsB.ID)
	if _, ae := e.s.GetApplication(e.ctx, wsBAdmin, accessB, appA.ID); ae == nil || ae.Status != 404 {
		t.Fatalf("wsB admin must get 404 for app in wsA, got %+v", ae)
	}
	if _, ae := e.s.ApproveApplication(e.ctx, wsBAdmin, accessB, appA.ID, "跨区审批"); ae == nil || ae.Status != 404 {
		t.Fatalf("wsB admin approve on wsA app must fail 404, got %+v", ae)
	}
	// Non-admin applying in wsA (wsBAdmin is not a member of wsA).
	_, ae = e.s.Apply(e.ctx, wsBAdmin, accessB, service.ApplyInput{TemplateID: tplA.ID, Title: "跨模板"}, "t10-cross")
	if ae == nil || ae.Status != 404 {
		t.Fatalf("template from another workspace must not be usable: %+v", ae)
	}

	// ListApplications as member only returns own applications.
	_, _ = e.s.Apply(e.ctx, userA2, accessA2, service.ApplyInput{TemplateID: tplA.ID, Title: "同事的申请"}, "t10-a2")
	memberList, _ := e.s.ListApplications(e.ctx, userA, accessA, service.AppListQuery{Page: 1, PageSize: 50})
	if memberList.Total != 1 || memberList.Items[0].ID != appA.ID {
		t.Fatalf("member list must only include own applications, got total=%d", memberList.Total)
	}
	// Member forcing applicantId of another user in query must be ignored (still only returns own applications, never colleague's).
	otherID := userA2.ID
	forcedList, _ := e.s.ListApplications(e.ctx, userA, accessA, service.AppListQuery{ApplicantID: &otherID, Page: 1, PageSize: 50})
	if forcedList.Total != 1 || forcedList.Items[0].ApplicantID == nil || *forcedList.Items[0].ApplicantID != userA.ID {
		t.Fatalf("member forcing applicantId must not leak colleague's applications, got %+v", forcedList.Items)
	}
	assertInvariants(t, e, "T10")
}

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

var _ = freePort
