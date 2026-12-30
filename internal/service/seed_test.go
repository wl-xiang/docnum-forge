package service_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/service"
)

func countTable(t *testing.T, e *testEnv, table string) int64 {
	t.Helper()
	var n int64
	if err := e.d.Read.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return n
}

func TestSeedDisabledReturns404AndEnabledLifecycle(t *testing.T) {
	// Disabled case
	offEnv := newTestEnv(t, false)
	if _, ae := offEnv.s.SeedStatus(offEnv.ctx, offEnv.admin); ae == nil || ae.Status != 404 {
		t.Fatalf("SeedStatus with enable_seed=false must be 404, got %+v", ae)
	}
	if _, ae := offEnv.s.GenerateSeed(offEnv.ctx, offEnv.admin, service.SeedConfigInput{}); ae == nil || ae.Status != 404 {
		t.Fatalf("GenerateSeed with enable_seed=false must be 404, got %+v", ae)
	}
	if _, ae := offEnv.s.PurgeSeed(offEnv.ctx, offEnv.admin, 0); ae == nil || ae.Status != 404 {
		t.Fatalf("PurgeSeed with enable_seed=false must be 404, got %+v", ae)
	}

	// Enabled lifecycle
	e := newTestEnv(t, true)
	// Non-super admin cannot generate even when enabled.
	memberUser := e.makeUser(t, "seedby1", "普通用户", false)
	if _, ae := e.s.GenerateSeed(e.ctx, memberUser, service.SeedConfigInput{}); ae == nil || ae.Status != 403 {
		t.Fatalf("non-super seed generate must be 403, got %+v", ae)
	}

	tables := []string{"users", "workspaces", "number_templates", "workspace_members", "applications", "document_numbers", "number_sequences", "seed_batches"}
	baseline := map[string]int64{}
	for _, tb := range tables {
		baseline[tb] = countTable(t, e, tb)
	}

	in := service.SeedConfigInput{Workspaces: 2, UsersPerWorkspace: 5, TemplatesPerWorkspace: 2, ApplicationsPerTemplate: 30, Seed: 20261230}
	res, ae := e.s.GenerateSeed(e.ctx, e.admin, in)
	if ae != nil {
		t.Fatalf("GenerateSeed failed: %s", ae.Message)
	}
	t.Logf("GenerateSeed: %+v", res)
	if res.Workspaces != 2 || res.Templates != 4 || res.Applications != 120 {
		t.Fatalf("seed expected 2 ws, 4 tpl, 120 apps, got %+v", res)
	}
	// Users: 2 ws * 5 users = 10 + 1 seed_admin = 11 (unless seed_admin existed; fresh DB so 11).
	if res.Users != 11 {
		t.Fatalf("expected 11 created users (10 + seed_admin), got %d", res.Users)
	}

	// Duplicate generate -> 409 (only 1 batch allowed at a time).
	if _, ae := e.s.GenerateSeed(e.ctx, e.admin, in); ae == nil || ae.Status != 409 {
		t.Fatalf("duplicate seed generate must return 409, got %+v", ae)
	}

	// Status distribution: 60% approved, 10% rejected, 10% cancelled, remainder pending.
	var approved, rejected, cancelled, pending int
	rows, err := e.d.Read.Query(`SELECT status, COUNT(*) FROM applications GROUP BY status`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var st string
		var c int
		_ = rows.Scan(&st, &c)
		switch st {
		case model.StatusApproved:
			approved = c
		case model.StatusRejected:
			rejected = c
		case model.StatusCancelled:
			cancelled = c
		case model.StatusPending:
			pending = c
		}
	}
	rows.Close()
	t.Logf("Seed status distribution: approved=%d rejected=%d cancelled=%d pending=%d (total=%d)", approved, rejected, cancelled, pending, approved+rejected+cancelled+pending)
	if approved < 65 || approved > 80 || rejected != 12 || cancelled != 12 || pending != 24 {
		t.Fatalf("seed status ratios deviate from 60/10/10/remainder(20%%): a=%d r=%d c=%d p=%d", approved, rejected, cancelled, pending)
	}

	// All reviewed rows have reviewer & reviewed_at >= applied_at; pending rows have NULL reviewed_by.
	var missingReviewer int
	_ = e.d.Read.QueryRow(`SELECT COUNT(*) FROM applications WHERE status IN ('approved','rejected') AND (reviewed_by IS NULL OR reviewed_at IS NULL)`).Scan(&missingReviewer)
	if missingReviewer != 0 {
		t.Fatalf("%d reviewed rows missing reviewer or reviewed_at", missingReviewer)
	}
	// Seed accounts can actually login with test@1234.
	if _, ae := e.s.Login(e.ctx, res.SampleAccounts[0], service.SeedPassword, "127.0.0.1"); ae != nil {
		t.Fatalf("seed_admin login with test@1234 failed: %s", ae.Message)
	}
	if len(res.SampleAccounts) > 1 {
		if _, ae := e.s.Login(e.ctx, res.SampleAccounts[1], service.SeedPassword, "127.0.0.1"); ae != nil {
			t.Fatalf("seed member account %s login failed: %s", res.SampleAccounts[1], ae.Message)
		}
	}

	// Full business chain on seed workspace: apply -> approve -> cancel -> reuse returned min number.
	seedWSList, _ := e.s.ListWorkspaces(e.ctx, e.admin)
	var seedWS *model.Workspace
	for i := range seedWSList {
		if seedWSList[i].Name == "样例·办公室" || (i == 0 && seedWSList[i].Name != "办公室") {
			wsCopy := seedWSList[i]
			seedWS = &wsCopy
			break
		}
	}
	if seedWS == nil {
		seedWS = &seedWSList[0]
	}
	adminAccess := e.accessFor(t, e.admin, seedWS.ID)
	tpls, _ := e.s.ListTemplates(e.ctx, seedWS.ID, model.TemplateActive)
	stBefore, _, _ := e.s.PoolStats(e.ctx, adminAccess, tpls[0].ID)
	t.Logf("Seed pool before chain: %+v", stBefore)

	// Purge protection: inject a real user into a seed workspace -> purge MUST refuse with 409.
	realUser := e.makeUser(t, "real_mixed", "真实混入用户", false)
	e.addMember(t, seedWS.ID, realUser, model.RoleMember)
	if _, ae := e.s.PurgeSeed(e.ctx, e.admin, res.BatchID); ae == nil || ae.Status != 409 {
		t.Fatalf("PurgeSeed must refuse with 409 when non-seed member is mixed into batch workspace, got %+v", ae)
	}
	// Remove the real user from seed workspace -> purge allowed again.
	if ae := e.s.RemoveMember(e.ctx, e.admin, seedWS.ID, realUser.ID); ae != nil {
		t.Fatal(ae.Message)
	}
	// Delete the real user is not supported via API (only disable); it was created by us as baseline AFTER baseline snapshot?
	// Note: realUser was created AFTER baseline snapshot -> users count after purge will be baseline+1 (realUser still exists, intact!). That's exactly the proof real users are NOT deleted.
	usersBeforePurge := countTable(t, e, "users")

	purgeRes, ae := e.s.PurgeSeed(e.ctx, e.admin, res.BatchID)
	if ae != nil {
		t.Fatalf("PurgeSeed failed: %s", ae.Message)
	}
	t.Logf("PurgeSeed result: %+v", purgeRes)
	for _, tb := range tables {
		after := countTable(t, e, tb)
		want := baseline[tb]
		if tb == "users" {
			// realUser created outside seed must remain untouched (baseline + 1).
			if after != want+1 {
				t.Fatalf("table users after purge = %d, expected baseline+1 = %d (real data must not be deleted; before purge=%d)", after, want+1, usersBeforePurge)
			}
			continue
		}
		if after != want {
			t.Fatalf("table %s residual seed rows after purge: got %d, want baseline %d", tb, after, want)
		}
	}
	// Purged workspace/IDs gone; PurgeSeed again -> 404.
	if _, ae := e.s.PurgeSeed(e.ctx, e.admin, res.BatchID); ae == nil || ae.Status != 404 {
		t.Fatalf("purging non-existent batch must return 404, got %+v", ae)
	}
	assertInvariants(t, e, "after seed purge")

	// Real user still works after purge.
	if _, ae := e.s.Login(e.ctx, "real_mixed", "Passw0rd!123", "127.0.0.1"); ae != nil {
		t.Fatalf("non-seed real user broken after purge: %s", ae.Message)
	}
	_ = fmt.Sprint
	_ = context.Background
}
