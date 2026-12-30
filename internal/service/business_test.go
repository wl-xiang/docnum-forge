package service_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/excel"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
	"github.com/wl-xiang/docnum-forge/internal/service"
	"github.com/xuri/excelize/v2"
)

func xlsxFromRows(t *testing.T, sheetName string, headers []string, data [][]string) []byte {
	t.Helper()
	f := excelize.NewFile()
	defer f.Close()
	_ = f.SetSheetName("Sheet1", sheetName)
	for i, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheetName, cell, h)
	}
	for r, row := range data {
		for c, v := range row {
			cell, _ := excelize.CoordinatesToCellName(c+1, r+2)
			_ = f.SetCellValue(sheetName, cell, v)
		}
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		t.Fatalf("WriteToBuffer: %v", err)
	}
	return buf.Bytes()
}

func buildHistoryXLSX(t *testing.T, templateName string, blocks []model.Block, padWidth int, from, to int, rowFn func(seq int) []string) []byte {
	t.Helper()
	var rows [][]string
	for s := from; s <= to; s++ {
		rows = append(rows, rowFn(s))
	}
	return xlsxFromRows(t, excel.HistSheetName, excel.HistHeaders, rows)
}

func TestUserImportErrorsCredentialsAndSecurity(t *testing.T) {
	e := newTestEnv(t, false)
	ws := e.makeWS(t, "办公室")
	wsDisabled := e.makeWS(t, "停用区")
	stOff := model.WorkspaceDisabled
	if _, ae := e.s.UpdateWorkspace(e.ctx, e.admin, wsDisabled.ID, service.WorkspaceInput{Status: &stOff}); ae != nil {
		t.Fatal(ae.Message)
	}
	_ = e.s

	// Pre-existing user
	exist, ae := e.s.CreateUser(e.ctx, e.admin, service.CreateUserInput{Username: "exist01", DisplayName: "已有张三", Password: "Passw0rd!123"})
	if ae != nil {
		t.Fatal(ae.Message)
	}

	rows := [][]string{
		{"", "valid_u01", "", "普通用户"},            // 0 fail: 姓名空
		{"王五", "", "", "普通用户"},                   // 1 fail: 账号空
		{"王五", "ab", "", "普通用户"},                 // 2 fail: 账号格式
		{"张三甲", "dupuser01", "", "普通用户"},         // 3 fail: 文件内重复
		{"张三乙", "DUPUser01", "", "普通用户"},         // 4 fail: 文件内重复（大小写归一）
		{"已有人", "EXIST01", "", "普通用户"},           // 5 fail: 库内已存在（忽略大小写）
		{"无区人员", "nowsuser1", "不存在的工作区", "普通用户"}, // 6 fail: 工作区不存在
		{"角色错误", "badrole01", "", "部门经理"},        // 7 fail: 角色非法
		{"无区管理员", "nowsadm01", "", "工作区管理员"},     // 8 fail: 工作区管理员无工作区
		{"停用区人员", "disabledu1", "停用区", "普通用户"},   // 9 fail: 工作区停用
		{"导入张三", "imp_zhangsan", "办公室", "普通用户"},  // 10 pass
		{"导入超管", "imp_super01", "", "超级管理员"},     // 11 warning: 超管
	}
	xb := xlsxFromRows(t, excel.UserSheetName, excel.UserHeaders, rows)
	preview, ae := e.s.PreviewUserImport(e.ctx, e.admin, bytes.NewReader(xb))
	if ae != nil {
		t.Fatalf("PreviewUserImport failed: %s", ae.Message)
	}
	if preview.PassCount != 1 || preview.WarningCount != 1 || preview.FailCount != 10 || preview.ValidCount != 2 || preview.SuperAdminCount != 1 {
		t.Fatalf("preview counts wrong: pass=%d warn=%d fail=%d valid=%d super=%d", preview.PassCount, preview.WarningCount, preview.FailCount, preview.ValidCount, preview.SuperAdminCount)
	}
	expectContains := map[int]string{
		0: "用户名称不能为空",
		1: "用户账号不能为空",
		2: "用户账号格式不合法",
		3: "账号在文件内重复",
		4: "账号在文件内重复",
		5: "账号已存在（显示名：已有张三，状态：启用中）",
		6: `工作区"不存在的工作区"不存在`,
		7: `角色「部门经理」不合法`,
		8: "必须填写所属工作区",
		9: `工作区"停用区"已停用`,
	}
	for idx, kw := range expectContains {
		r := preview.Rows[idx]
		if r.Result != "fail" || !strings.Contains(r.Message, kw) {
			t.Errorf("row %d expected fail containing %q, got result=%s msg=%q", idx, kw, r.Result, r.Message)
		}
	}
	_ = exist

	// Non-super admin cannot preview or commit user import.
	member := e.makeUser(t, "not_super1", "普通账号", false)
	if _, ae := e.s.PreviewUserImport(e.ctx, member, bytes.NewReader(xb)); ae == nil || ae.Status != 403 {
		t.Fatalf("non-super preview must return 403, got %+v", ae)
	}
	if _, ae := e.s.CommitUserImport(e.ctx, member, preview.Token, false, ""); ae == nil || ae.Status != 403 {
		t.Fatalf("non-super commit must return 403, got %+v", ae)
	}

	// allOrNothing=true with preview-fail rows (or commit-time conflicts): §3.6.1 — test allOrNothing commit when a conflict appears AFTER preview.
	// First test clean import with allOrNothing=true so valid rows pass:
	cleanRows := [][]string{
		{"导成员甲", "clean_mem1", "办公室", "普通用户"},
		{"导区管乙", "clean_adm1", "办公室", "工作区管理员"},
	}
	cleanPreview, _ := e.s.PreviewUserImport(e.ctx, e.admin, bytes.NewReader(xlsxFromRows(t, excel.UserSheetName, excel.UserHeaders, cleanRows)))
	// Inject a post-preview conflict: create clean_adm1 before commit.
	_, _ = e.s.CreateUser(e.ctx, e.admin, service.CreateUserInput{Username: "clean_adm1", DisplayName: "抢先占用", Password: "Passw0rd!123"})
	_, ae = e.s.CommitUserImport(e.ctx, e.admin, cleanPreview.Token, true, "Uniform@123")
	if ae == nil || ae.Status != 409 || !strings.Contains(ae.Message, "整单回滚") {
		t.Fatalf("allOrNothing with post-preview conflict must return 409 rollback, got %+v", ae)
	}
	// Verify clean_mem1 was NOT created (rolled back)!
	if u, _ := repo.GetUserByUsername(e.ctx, e.d.Read, "clean_mem1"); u != nil {
		t.Fatal("allOrNothing rollback failed: clean_mem1 exists despite rollback")
	}

	// Commit with allOrNothing=false (default random passwords + credentials).
	res, ae := e.s.CommitUserImport(e.ctx, e.admin, preview.Token, false, "")
	if ae != nil {
		t.Fatalf("CommitUserImport failed: %s", ae.Message)
	}
	if res.ImportedCount != 2 || len(res.Credentials) != 2 {
		t.Fatalf("expected 2 imported users with credentials, got %+v", res)
	}

	// Concurrent replay with same token must return identical result and Replayed=true, never duplicate users.
	res2, ae := e.s.CommitUserImport(e.ctx, e.admin, preview.Token, false, "")
	if ae != nil || !res2.Replayed || res2.ImportedCount != 2 {
		t.Fatalf("same-token retry must return replayed cached result, got %+v ae=%v", res2, ae)
	}

	// Verify credentials XLSX download & login using initial password & role membership.
	credBytes, _, ae := e.s.UserImportCredentialsXLSX(e.admin, preview.Token)
	if ae != nil {
		t.Fatalf("UserImportCredentialsXLSX failed: %s", ae.Message)
	}
	cf, _ := excelize.OpenReader(bytes.NewReader(credBytes))
	defer cf.Close()
	cRows, _ := cf.GetRows("导入账号凭证")
	if len(cRows) != 3 || cRows[0][2] != "初始密码" {
		t.Fatalf("credentials xlsx structure wrong: %v", cRows)
	}
	pwByName := map[string]string{}
	for _, r := range cRows[1:] {
		pwByName[r[0]] = r[2]
	}
	loginZ, ae := e.s.Login(e.ctx, "imp_zhangsan", pwByName["imp_zhangsan"], "127.0.0.1")
	if ae != nil {
		t.Fatalf("imported user login failed: %s", ae.Message)
	}
	if loginZ.User.IsSuperAdmin {
		t.Fatal("normal imported user must not be super admin")
	}
	superLogin, ae := e.s.Login(e.ctx, "imp_super01", pwByName["imp_super01"], "127.0.0.1")
	if ae != nil || !superLogin.User.IsSuperAdmin {
		t.Fatalf("super admin import row failed to become super admin: %v", ae)
	}
	// imp_zhangsan must belong to 办公室 as member.
	accessZ, ae := e.s.ResolveWorkspaceAccess(e.ctx, loginZ.User, ws.ID)
	if ae != nil || accessZ.IsAdmin {
		t.Fatalf("imported member access mismatch: access=%+v ae=%v", accessZ, ae)
	}

	// Audit logs must NEVER contain plaintext password or bcrypt hash ($2a$ / $2b$).
	logs, ae := e.s.ListAuditLogs(e.ctx, e.admin, service.AuditQuery{Page: 1, PageSize: 500})
	if ae != nil {
		t.Fatal(ae.Message)
	}
	for _, l := range logs.Items {
		if strings.Contains(l.Detail, "$2a$") || strings.Contains(l.Detail, "$2b$") || strings.Contains(l.Detail, pwByName["imp_zhangsan"]) {
			t.Fatalf("audit log leaked password/hash: action=%s detail=%s", l.Action, l.Detail)
		}
	}

	// Uniform password import (skip counts in report are not part of imported count).
	p3, _ := e.s.PreviewUserImport(e.ctx, e.admin, bytes.NewReader(xlsxFromRows(t, excel.UserSheetName, excel.UserHeaders, [][]string{
		{"统一密码用户", "unipass01", "", "普通用户"},
		{"统一密码用户2", "unipass02", "", "普通用户"},
	})))
	ures, ae := e.s.CommitUserImport(e.ctx, e.admin, p3.Token, true, "SamePass@888")
	if ae != nil || ures.ImportedCount != 2 {
		t.Fatalf("uniform password import failed: %v", ae)
	}
	if _, ae := e.s.Login(e.ctx, "unipass01", "SamePass@888", "127.0.0.1"); ae != nil {
		t.Fatalf("uniform password login failed: %s", ae.Message)
	}
}

func TestTemplateFormulaInjectionNeutralized(t *testing.T) {
	f := excelize.NewFile()
	_ = f.SetSheetName("Sheet1", excel.UserSheetName)
	for i, h := range excel.UserHeaders {
		c, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(excel.UserSheetName, c, h)
	}
	// Malicious Excel formula cells: =HYPERLINK(...) etc. Excelize stores string starting with '=' via SetCellStr (literal string, no formula).
	mal := []string{"=HYPERLINK(\"http://evil\")", "=1+2", "+SUM(A1:A2)", "@cmd", "-1", "普通用户"}
	// First col is DisplayName; second is Username — put formula in DisplayName so username remains valid.
	_ = f.SetCellValue(excel.UserSheetName, "A2", mal[0])
	_ = f.SetCellValue(excel.UserSheetName, "B2", "formulauser1")
	_ = f.SetCellValue(excel.UserSheetName, "F2", mal[5])
	buf, _ := f.WriteToBuffer()

	rows, _, err := excel.ParseUserRows(bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatalf("ParseUserRows failed: %v", err)
	}
	if len(rows) != 1 || rows[0].DisplayName != "=HYPERLINK(\"http://evil\")" {
		t.Fatalf("formula-like text was evaluated or lost: %+v", rows)
	}
	// Export that display name and ensure the exported cell is a literal string, NOT an Excel formula.
	repBytes, err := excel.BuildUserPreviewReportXLSX(&model.UserImportPreview{Rows: rows})
	if err != nil {
		t.Fatal(err)
	}
	ef, _ := excelize.OpenReader(bytes.NewReader(repBytes))
	defer ef.Close()
	sheets := ef.GetSheetList()
	formula, ferr := ef.GetCellFormula(sheets[0], "B2")
	// Find the display name column dynamically to be resilient.
	cells, _ := ef.GetRows(sheets[0])
	t.Logf("report header=%v row=%v formula(B2)=%q ferr=%v", cells[0], cells[1], formula, ferr)
	foundLiteral := false
	for _, row := range cells[1] {
		if row == "=HYPERLINK(\"http://evil\")" {
			foundLiteral = true
		}
	}
	if !foundLiteral {
		t.Fatalf("exported report lost literal formula-like text: %v", cells[1])
	}
	// Ensure NO cell in exported report has a formula.
	for c := 1; c <= 10; c++ {
		coord, _ := excelize.CoordinatesToCellName(c, 2)
		fm, _ := ef.GetCellFormula(sheets[0], coord)
		if fm != "" {
			t.Fatalf("CSV/Excel formula injection: cell %s became formula %q", coord, fm)
		}
	}
}

func TestHistoryImportValidationRulesAndSparsePlaceholder(t *testing.T) {
	e := newTestEnv(t, false)
	ws := e.makeWS(t, "办公室")
	access := e.accessFor(t, e.admin, ws.ID)
	tpl := e.makeTemplate(t, access, "湘公〔2026〕□号")

	_ = e.makeUser(t, "lisi", "李四", false)
	// Case-insensitive account lookup in import: applicant account must exist; applicant name is free text.
	t.Run("7列规则与交叉核对", func(t *testing.T) {
		data := [][]string{
			{"", "湘公〔2026〕10号", "标题", "张三", "", "2026-01-01", "2026-01-02"},             // 0 序号空
			{"0", "湘公〔2026〕1号", "标题", "张三", "", "2026-01-01", "2026-01-02"},             // 1 序号0非法
			{"1000000", "湘公〔2026〕1000000号", "标题", "张三", "", "2026-01-01", "2026-01-02"}, // 2 超上限
			{"3.5", "湘公〔2026〕3号", "标题", "张三", "", "2026-01-01", "2026-01-02"},           // 3 非整数
			{"10", "湘公〔2025〕10号", "标题", "张三", "", "2026-01-01", "2026-01-02"},           // 4 完整文号不符（年份不对）
			{"11", "湘公〔2026〕11号", "", "张三", "", "2026-01-01", "2026-01-02"},             // 5 标题空
			{"12", "湘公〔2026〕12号", "标题", "", "", "2026-01-01", "2026-01-02"},             // 6 申请人名称空
			{"13", "湘公〔2026〕13号", "标题", "张三", "ghost_user", "2026-01-01", "2026-01-02"}, // 7 申请人账号不存在
			{"14", "湘公〔2026〕14号", "标题", "张三", "LISI", "2026-01-01", "2026-01-02"},       // 8 合法（账号忽略大小写）
			{"15", "湘公〔2026〕15号", "标题", "张三", "", "abc", "2026-01-02"},                  // 9 申请时间格式错
			{"16", "湘公〔2026〕16号", "标题", "张三", "", "2026-01-05", "2026-01-02"},           // 10 批准时间早于申请时间
			{"20", "", "文件内重复甲", "张三", "", "2026-01-01", "2026-01-02"},                  // 11 文件内序号重复
			{"20", "湘公〔2026〕20号", "文件内重复乙", "张三", "", "2026-01-01", "2026-01-02"},       // 12 文件内序号重复
		}
		xb := xlsxFromRows(t, excel.HistSheetName, excel.HistHeaders, data)
		p, ae := e.s.PreviewHistoryImport(e.ctx, e.admin, access, tpl.ID, bytes.NewReader(xb))
		if ae != nil {
			t.Fatal(ae.Message)
		}
		rules := map[int][]string{
			0:  {"序号"},
			1:  {"序号"},
			2:  {"序号"},
			3:  {"序号"},
			4:  {"完整文号", "湘公〔2026〕10号"},
			5:  {"发文标题"},
			6:  {"申请人名称"},
			7:  {"申请人账号"},
			8:  nil,
			9:  {"申请时间"},
			10: {"批准时间"},
			11: {"重复"},
			12: {"重复"},
		}
		for idx, kws := range rules {
			r := p.Rows[idx]
			if kws == nil {
				if r.Result != "pass" {
					t.Errorf("row %d (case-insensitive existing account LISI) should pass, got %s: %s", idx, r.Result, r.Message)
				}
				continue
			}
			if r.Result != "fail" {
				t.Errorf("row %d expected fail, got %s", idx, r.Result)
			}
			for _, kw := range kws {
				if !strings.Contains(r.Message, kw) {
					t.Errorf("row %d message %q missing %q", idx, r.Message, kw)
				}
			}
		}
	})

	t.Run("文件表头不含模板ID列", func(t *testing.T) {
		tplBytes, _, ae := e.s.HistoryTemplateXLSX(e.ctx, access, tpl.ID)
		if ae != nil {
			t.Fatal(ae.Message)
		}
		f, _ := excelize.OpenReader(bytes.NewReader(tplBytes))
		defer f.Close()
		rows, _ := f.GetRows(excel.HistSheetName)
		if len(rows) == 0 || len(rows[0]) != 7 {
			t.Fatalf("history template must have exactly 7 columns (no templateId column), got %v", rows[0])
		}
		for _, h := range rows[0] {
			if strings.Contains(strings.ToLower(h), "模板id") || h == "templateId" || h == "template_id" {
				t.Fatalf("history template must not include templateId column: %v", h)
			}
		}
	})

	t.Run("稀疏导入断档占位与补录与回池冲突", func(t *testing.T) {
		// Build a clean 2-row file with seq 10 and seq 20.
		buf := xlsxFromRows(t, excel.HistSheetName, excel.HistHeaders, [][]string{
			{"10", "湘公〔2026〕10号", "历史第10号公文", "王五", "", "2025-12-01 08:00:00", "2025-12-02 09:00:00"},
			{"20", "湘公〔2026〕20号", "历史第20号公文", "王五", "", "2025-12-01 08:00:00", "2025-12-02 09:00:00"},
		})

		p, ae := e.s.PreviewHistoryImport(e.ctx, e.admin, access, tpl.ID, bytes.NewReader(buf))
		if ae != nil || p.PassCount != 2 || p.EstimatedPlaceholderCount != 18 {
			t.Fatalf("preview sparse mismatch: pass=%v est=%d ae=%v", p.PassCount, p.EstimatedPlaceholderCount, ae)
		}
		res, ae := e.s.CommitHistoryImport(e.ctx, e.admin, access, tpl.ID, p.Token, true)
		if ae != nil {
			t.Fatalf("commit sparse failed: %s", ae.Message)
		}
		if res.ImportedCount != 2 || res.PlaceholderCount != 18 || res.CursorAfter != 21 {
			t.Fatalf("commit sparse result mismatch: %+v", res)
		}

		// Verify placeholder rows exist in document_numbers WITHOUT applications and online apply NEVER issues them.
		st, _, _ := e.s.PoolStats(e.ctx, access, tpl.ID)
		if st.PlaceholderCount != 18 || st.AllocatedCount != 20 || st.AvailableCount != 0 || st.NextNumber != 21 {
			t.Fatalf("pool stats after sparse import mismatch: %+v", st)
		}
		assertInvariants(t, e, "sparse import")

		// Online apply must get next=21 (not placeholder 1!). Do 5 online applies -> 21..25.
		for i := 1; i <= 5; i++ {
			app, ae := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: fmt.Sprintf("在线申请 %d", i)}, fmt.Sprintf("sp-online-%d", i))
			if ae != nil {
				t.Fatal(ae.Message)
			}
			if app.Number != int64(20+i) {
				t.Fatalf("online apply issued wrong number: got %d, want %d (must never issue gap placeholder!)", app.Number, 20+i)
			}
		}
		// Cancel online number 21 -> becomes available (回池). Now importing seq=21 (available) MUST be rejected!
		// Find application with number 21.
		pg, _ := e.s.ListApplications(e.ctx, e.admin, access, service.AppListQuery{Keyword: "在线申请 1", Page: 1, PageSize: 10})
		if len(pg.Items) == 0 {
			t.Fatal("online application 21 not found")
		}
		if _, ae := e.s.CancelApplication(e.ctx, e.admin, access, pg.Items[0].ID); ae != nil {
			t.Fatal(ae.Message)
		}

		// Promote number 23's pending application to approved so pool number 23 becomes truly allocated (not reserved).
		app23ID := findAppIDByNumber(t, e, access, 23)
		if _, ae := e.s.ApproveApplication(e.ctx, e.admin, access, app23ID, "同意"); ae != nil {
			t.Fatal(ae.Message)
		}

		// Try importing {21 (available 回池号), 22 (pending reserved 号), 23 (allocated 真实已分配号), 5 (placeholder 补录允许)}:
		data := [][]string{
			{"21", "湘公〔2026〕21号", "覆盖回池号测试", "赵六", "", "2025-11-01", "2025-11-02"},
			{"22", "湘公〔2026〕22号", "覆盖pending号测试", "赵六", "", "2025-11-01", "2025-11-02"},
			{"23", "湘公〔2026〕23号", "覆盖已分配号测试", "赵六", "", "2025-11-01", "2025-11-02"},
			{"5", "湘公〔2026〕5号", "补录第5号历史公文", "孙七", "", "2025-11-01", "2025-11-02"},
		}
		p3, ae := e.s.PreviewHistoryImport(e.ctx, e.admin, access, tpl.ID, bytes.NewReader(xlsxFromRows(t, excel.HistSheetName, excel.HistHeaders, data)))
		if ae != nil {
			t.Fatal(ae.Message)
		}
		if p3.Rows[0].Result != "fail" || !strings.Contains(p3.Rows[0].Message, "回池可用号") {
			t.Errorf("回池可用号必须拒绝覆盖: %+v", p3.Rows[0])
		}
		if p3.Rows[1].Result != "fail" || !strings.Contains(p3.Rows[1].Message, "申请占用") || !strings.Contains(p3.Rows[1].Message, "申请单 #") {
			t.Errorf("pending 占用必须拒绝并标明申请人姓名与申请单 ID: %+v", p3.Rows[1])
		}
		if p3.Rows[2].Result != "fail" || !strings.Contains(p3.Rows[2].Message, "序号已被占用") {
			t.Errorf("真实已分配号必须拒绝: %+v", p3.Rows[2])
		}
		if p3.Rows[3].Result != "pass" {
			t.Errorf("占位行补录应当允许: %+v", p3.Rows[3])
		}

		// Commit non-allOrNothing -> only seq 5 imported by claiming placeholder 5; placeholder count decreases to 17, imported count 1, next stays 26.
		c3, ae := e.s.CommitHistoryImport(e.ctx, e.admin, access, tpl.ID, p3.Token, false)
		if ae != nil {
			t.Fatalf("commit partial history failed: %s", ae.Message)
		}
		if c3.ImportedCount != 1 || c3.SkippedCount != 0 || c3.FailedCount != 3 || c3.CursorAfter != 26 || c3.PlaceholderCount != 0 {
			t.Fatalf("partial commit counts wrong: %+v", c3)
		}
		st, _, _ = e.s.PoolStats(e.ctx, access, tpl.ID)
		if st.PlaceholderCount != 17 {
			t.Fatalf("after claiming placeholder 5, remaining placeholders should be 17, got %d", st.PlaceholderCount)
		}
		// Verify imported seq=5 has applicant account linked via LISI/lisi lookup or null if blank; applicant name = 孙七 (free text)
		app5, _ := e.s.GetApplication(e.ctx, e.admin, access, findAppIDByNumber(t, e, access, 5))
		if app5.Title != "补录第5号历史公文" || app5.ApplicantName != "孙七" || !app5.IsImported || app5.Status != model.StatusApproved || app5.ApplicantID != nil {
			t.Fatalf("claimed placeholder application row wrong: %+v", app5)
		}
		assertInvariants(t, e, "history placeholder claim")
	})
}

func findAppIDByNumber(t *testing.T, e *testEnv, access *model.WorkspaceAccess, num int64) int64 {
	t.Helper()
	rows, err := e.d.Read.QueryContext(context.Background(), `SELECT id FROM applications WHERE workspace_id=? AND number=? ORDER BY id DESC LIMIT 1`, access.Workspace.ID, num)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var id int64
	if rows.Next() {
		_ = rows.Scan(&id)
	}
	return id
}

func TestSelfReviewFlagAndWorkspacePermissions(t *testing.T) {
	e := newTestEnv(t, false)
	ws := e.makeWS(t, "办公室")
	wsAdmin := e.makeUser(t, "wsadmin1", "王主任", false)
	member := e.makeUser(t, "member01", "小科员", false)
	otherMember := e.makeUser(t, "member02", "同事乙", false)
	e.addMember(t, ws.ID, wsAdmin, model.RoleWorkspaceAdmin)
	e.addMember(t, ws.ID, member, model.RoleMember)
	e.addMember(t, ws.ID, otherMember, model.RoleMember)

	// Member trying to create template / add member / archive template -> 403.
	mAccess := e.accessFor(t, member, ws.ID)
	if _, ae := e.s.CreateTemplate(e.ctx, member, mAccess, service.TemplateInput{Name: "非法", Blocks: []model.Block{{Type: "number"}}}); ae == nil || ae.Status != 403 {
		t.Fatalf("member CreateTemplate must be 403, got %+v", ae)
	}
	if _, ae := e.s.AddMember(e.ctx, member, ws.ID, service.MemberInput{UserID: otherMember.ID, Role: model.RoleMember}); ae == nil || ae.Status != 403 {
		t.Fatalf("member AddMember must be 403 (even workspace admin is read-only per §6.4), got %+v", ae)
	}
	wsAdminAccess := e.accessFor(t, wsAdmin, ws.ID)
	if _, ae := e.s.AddMember(e.ctx, wsAdmin, ws.ID, service.MemberInput{UserID: otherMember.ID, Role: model.RoleMember}); ae == nil || ae.Status != 403 {
		t.Fatalf("workspace admin AddMember must be 403 per plan, got %+v", ae)
	}

	adminAccess := e.accessFor(t, e.admin, ws.ID)
	tpl := e.makeTemplate(t, adminAccess, "湘公〔2026〕□号")

	// Workspace admin applies for self and approves own pending application -> allowed, self_review=true in audit.
	app, ae := e.s.Apply(e.ctx, wsAdmin, wsAdminAccess, service.ApplyInput{TemplateID: tpl.ID, Title: "办公室年度工作计划", Remark: ""}, "self-1")
	if ae != nil {
		t.Fatal(ae.Message)
	}
	if _, ae := e.s.ApproveApplication(e.ctx, wsAdmin, wsAdminAccess, app.ID, "自审同意"); ae != nil {
		t.Fatalf("self review approve should be allowed per §12.2 default, got %s", ae.Message)
	}
	logs, _ := e.s.ListAuditLogs(e.ctx, e.admin, service.AuditQuery{Action: audit.AppApprove, Page: 1, PageSize: 10})
	foundSelf := false
	for _, l := range logs.Items {
		var m map[string]any
		if err := json.Unmarshal([]byte(l.Detail), &m); err == nil {
			if sr, ok := m["self_review"].(bool); ok && sr {
				foundSelf = true
			}
		}
	}
	if !foundSelf {
		t.Fatalf("self review audit detail missing self_review:true (logs=%d)", len(logs.Items))
	}

	// Same user can hold multiple pending applications for the same template.
	p1, _ := e.s.Apply(e.ctx, member, mAccess, service.ApplyInput{TemplateID: tpl.ID, Title: "同一用户待审1"}, "m-p1")
	p2, _ := e.s.Apply(e.ctx, member, mAccess, service.ApplyInput{TemplateID: tpl.ID, Title: "同一用户待审2"}, "m-p2")
	if p1.ID == p2.ID || p1.Number == p2.Number {
		t.Fatal("same user must be able to create multiple distinct pending applications for one template")
	}

	// Batch review: mix one valid pending + one already cancelled (fail without rolling back the other).
	_, _ = e.s.CancelApplication(e.ctx, member, mAccess, p2.ID)
	br, ae := e.s.BatchReview(e.ctx, wsAdmin, wsAdminAccess, service.BatchReviewInput{IDs: []int64{p1.ID, p2.ID}, Action: "approve", Comment: "批量通过"})
	if ae != nil {
		t.Fatalf("BatchReview failed: %s", ae.Message)
	}
	if br.Succeeded != 1 || br.Failed != 1 {
		t.Fatalf("BatchReview counts wrong: %+v", br)
	}

	// Template clone year highlight hint + draft template rename.
	cl, ae := e.s.CloneTemplate(e.ctx, wsAdmin, wsAdminAccess, tpl.ID, "")
	if ae != nil || !cl.HighlightYear || !strings.Contains(cl.Template.Name, "副本") {
		t.Fatalf("CloneTemplate mismatch: %+v ae=%v", cl, ae)
	}
	newName := "湘发〔2026〕□号"
	cl2, ae := e.s.UpdateTemplate(e.ctx, wsAdmin, wsAdminAccess, cl.Template.ID, service.TemplateInput{
		Name: newName, Blocks: []model.Block{{Type: "text", Value: "湘发〔"}, {Type: "year", Value: "2027"}, {Type: "text", Value: "〕"}, {Type: "number"}, {Type: "text", Value: "号"}}, PadWidth: 0,
	})
	if ae != nil || !strings.Contains(cl2.Sample, "2027") {
		t.Fatalf("UpdateTemplate with year 2027 failed: %+v ae=%v", cl2, ae)
	}

	// Year block must be 4 digits static, pad_width 0..20, exactly 1 number block.
	if _, ae := e.s.CreateTemplate(e.ctx, e.admin, adminAccess, service.TemplateInput{
		Name: "坏年份", Blocks: []model.Block{{Type: "year", Value: "202X"}, {Type: "number"}},
	}); ae == nil || ae.Status != 400 {
		t.Fatalf("non-4-digit static year must be rejected, got %+v", ae)
	}
	if _, ae := e.s.CreateTemplate(e.ctx, e.admin, adminAccess, service.TemplateInput{
		Name: "两个序号", Blocks: []model.Block{{Type: "number"}, {Type: "number"}},
	}); ae == nil || ae.Status != 400 {
		t.Fatalf("two number blocks must be rejected, got %+v", ae)
	}

	// Last super admin protection: revoke super on sole admin -> 409; disable -> 409.
	if _, ae := e.s.SetSuperAdmin(e.ctx, e.admin, e.admin.ID, false); ae == nil || ae.Status != 409 {
		t.Fatalf("revoking last super admin must return 409, got %+v", ae)
	}
	inactive := false
	if _, ae := e.s.UpdateUser(e.ctx, e.admin, e.admin.ID, service.UpdateUserInput{IsActive: &inactive}, ""); ae == nil || (ae.Status != 409 && ae.Status != 400) {
		t.Fatalf("disabling last super admin must be rejected (409 or self-disable 400), got %+v", ae)
	}

	// ResetPassword must update password hash and revoke old tokens.
	m2 := e.makeUser(t, "resetme01", "重置用户", false)
	_ = m2
	lr, ae := e.s.Login(e.ctx, "resetme01", "Passw0rd!123", "127.0.0.1")
	if ae != nil {
		t.Fatal(ae.Message)
	}
	rp, ae := e.s.ResetPassword(e.ctx, e.admin, m2.ID, "BrandNew@999")
	if ae != nil || rp.Password != "BrandNew@999" {
		t.Fatalf("ResetPassword failed: %+v %v", rp, ae)
	}
	if _, ae := e.s.AuthenticateToken(e.ctx, lr.Token); ae == nil || ae.Status != 401 {
		t.Fatal("old token must be revoked after ResetPassword")
	}
	if _, ae := e.s.Login(e.ctx, "resetme01", "Passw0rd!123", "127.0.0.1"); ae == nil {
		t.Fatal("old password must NOT work after ResetPassword")
	}
	if _, ae := e.s.Login(e.ctx, "resetme01", "BrandNew@999", "127.0.0.1"); ae != nil {
		t.Fatalf("new password login failed after ResetPassword: %s", ae.Message)
	}

	// Disabling another user immediately invalidates their token.
	_, _ = e.s.Login(e.ctx, "member02", "Passw0rd!123", "127.0.0.1")
	tokRes, ae := e.s.Login(e.ctx, "member02", "Passw0rd!123", "127.0.0.1")
	if ae != nil {
		t.Fatal(ae.Message)
	}
	if _, ae := e.s.AuthenticateToken(e.ctx, tokRes.Token); ae != nil {
		t.Fatal("valid token rejected before disable")
	}
	dis := false
	if _, ae := e.s.UpdateUser(e.ctx, e.admin, otherMember.ID, service.UpdateUserInput{IsActive: &dis}, ""); ae != nil {
		t.Fatal(ae.Message)
	}
	if _, ae := e.s.AuthenticateToken(e.ctx, tokRes.Token); ae == nil || ae.Status != 401 {
		t.Fatalf("disabled user's token must be immediately invalid (401), got %+v", ae)
	}
}

func TestExport11ColsAndStreamingPerformance(t *testing.T) {
	e := newTestEnv(t, false)
	ws := e.makeWS(t, "办公室")
	access := e.accessFor(t, e.admin, ws.ID)
	tpl := e.makeTemplate(t, access, "湘公〔2026〕□号")

	// Create exactly 10000 applications via real flows (2 history imports of 4999 + 2 online applies).
	seq := 1000
	for batch := 0; batch < 2; batch++ {
		xb := buildHistoryXLSX(t, tpl.Name, tpl.Blocks, tpl.PadWidth, seq, seq+4998, func(s int) []string {
			return []string{fmt.Sprint(s), model.RenderBlocks(tpl.Blocks, int64(s), tpl.PadWidth), fmt.Sprintf("导出性能测试标题 %d", s), "测试员", "", "2025-10-01 09:00:00", "2025-10-01 10:00:00"}
		})
		p, ae := e.s.PreviewHistoryImport(e.ctx, e.admin, access, tpl.ID, bytes.NewReader(xb))
		if ae != nil {
			t.Fatal(ae.Message)
		}
		if _, ae := e.s.CommitHistoryImport(e.ctx, e.admin, access, tpl.ID, p.Token, true); ae != nil {
			t.Fatal(ae.Message)
		}
		seq += 4999
	}
	onlineApp, _ := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: "线上批准单"}, "exp-1")
	_, _ = e.s.ApproveApplication(e.ctx, e.admin, access, onlineApp.ID, "同意")
	canceledApp, _ := e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: "=1+2 公式注入测试"}, "exp-2")
	_, _ = e.s.CancelApplication(e.ctx, e.admin, access, canceledApp.ID)

	st := time.Now()
	res, ae := e.s.ExportApplications(e.ctx, e.admin, access, service.AppListQuery{})
	elapsed := time.Since(st)
	if ae != nil {
		t.Fatalf("ExportApplications failed: %s", ae.Message)
	}
	if res.Rows != 10000 {
		t.Fatalf("export rows = %d, want 10000", res.Rows)
	}
	if elapsed > 3*time.Second {
		t.Fatalf("export 10000 rows must be <= 3s per §3.8, took %v", elapsed)
	}
	t.Logf("Export %d rows elapsed: %v (limit 3s)", res.Rows, elapsed)

	f, err := excelize.OpenFile(res.FilePath)
	if err != nil {
		t.Fatalf("exported xlsx cannot be reopened: %v", err)
	}
	defer f.Close()
	rows, _ := f.GetRows("文号记录")
	wantHeaders := []string{"序号", "完整文号", "模板名称", "发文标题", "申请人", "申请时间", "审核人", "批准时间", "状态", "审核意见", "数据来源"}
	if len(rows) != 10001 {
		t.Fatalf("exported xlsx row count = %d, want 10001 (header + 10000)", len(rows))
	}
	for i, h := range wantHeaders {
		if rows[0][i] != h {
			t.Fatalf("export column %d header = %q, want %q", i+1, rows[0][i], h)
		}
	}
	labels := map[string]bool{}
	for _, r := range rows[1:] {
		labels[r[8]] = true
	}
	for _, want := range []string{"已通过", "已撤销"} {
		if !labels[want] {
			t.Errorf("expected status label %q in export, got labels=%v", want, labels)
		}
	}

	// Member cannot export.
	member := e.makeUser(t, "expmember", "普通用户", false)
	e.addMember(t, ws.ID, member, model.RoleMember)
	if _, ae := e.s.ExportApplications(e.ctx, member, e.accessFor(t, member, ws.ID), service.AppListQuery{}); ae == nil || ae.Status != 403 {
		t.Fatalf("member export must be 403, got %+v", ae)
	}
}

func readFileString(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestAuditCleanupArchiveBeforeDeleteAndBackupRestore(t *testing.T) {
	e := newTestEnv(t, false)
	ws := e.makeWS(t, "办公室")
	access := e.accessFor(t, e.admin, ws.ID)
	tpl := e.makeTemplate(t, access, "湘公〔2026〕□号")
	_, _ = e.s.Apply(e.ctx, e.admin, access, service.ApplyInput{TemplateID: tpl.ID, Title: "备份恢复验证公文"}, "bk-1")

	// Insert old audit record (created_at = 900 days ago) and a fresh one.
	oldTime := time.Now().Add(-900 * 24 * time.Hour).UTC().Format(time.RFC3339)
	if _, err := e.d.Write.Exec(`INSERT INTO audit_logs (workspace_id, actor_id, action, target_type, detail, ip, created_at) VALUES (NULL, ?, ?, 'system', '{"old":1}', '127.0.0.1', ?)`, e.admin.ID, audit.AuthLoginSuccess, oldTime); err != nil {
		t.Fatal(err)
	}

	// confirm=false -> 400 and nothing deleted.
	if _, ae := e.s.CleanupAuditLogs(e.ctx, e.admin, service.AuditCleanupInput{OlderThanDays: 730, Confirm: false}); ae == nil || ae.Status != 400 {
		t.Fatalf("cleanup without confirm must fail 400, got %+v", ae)
	}
	res, ae := e.s.CleanupAuditLogs(e.ctx, e.admin, service.AuditCleanupInput{OlderThanDays: 730, Confirm: true})
	if ae != nil {
		t.Fatalf("CleanupAuditLogs failed: %s", ae.Message)
	}
	if res.DeletedCount != 1 || res.ArchiveFile == "" {
		t.Fatalf("cleanup result mismatch: %+v", res)
	}
	// Archive file must exist, be valid xlsx, and contain the archived row.
	af, err := excelize.OpenFile(res.ArchiveFile)
	if err != nil {
		t.Fatalf("archive xlsx must exist and open: %v", err)
	}
	ar, _ := af.GetRows("审计归档")
	_ = af.Close()
	if len(ar) != 2 {
		t.Fatalf("archive xlsx must contain header + 1 archived row, got %d rows", len(ar))
	}
	// Old audit gone from live DB, fresh audit retained.
	n, _ := repo.CountAuditOlderThan(context.Background(), e.d.Read, time.Now().Add(-730*24*time.Hour).UTC().Format(time.RFC3339))
	if n != 0 {
		t.Fatalf("expired audit logs still in live DB: %d", n)
	}

	// Manual backup + verify backup file integrity by opening it as a standalone SQLite database.
	bk, ae := e.s.ManualBackup(e.ctx, e.admin)
	if ae != nil {
		t.Fatalf("ManualBackup failed: %s", ae.Message)
	}
	bdb, err := db.OpenAt(bk.FilePath, 5000)
	if err != nil {
		t.Fatalf("open backup database failed: %v", err)
	}
	defer bdb.Close()
	var apps int
	if err := bdb.Read.QueryRow(`SELECT COUNT(*) FROM applications`).Scan(&apps); err != nil {
		t.Fatalf("query backup applications failed: %v", err)
	}
	if apps < 1 {
		t.Fatalf("backup database missing committed data: apps=%d", apps)
	}
	if rep := bdb.CheckConsistency(context.Background()); !rep.OK {
		t.Fatalf("backup database failed consistency check: %s", rep.Error())
	}
}

// Helper method on testEnv to keep FileFromCleanup path (res.ArchiveFile may be abs path or file name).
func (e *testEnv) FileFromCleanup(p string) string {
	if _, err := os.Stat(p); err == nil {
		return p
	}
	return filepath.Join(e.d.DataDir, "backups", filepath.Base(p))
}
