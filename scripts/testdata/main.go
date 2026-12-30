package main

// Generates deterministic .xlsx fixtures for Chrome 84 E2E upload tests using the project's
// own excelize dependency (no npm package installation needed).
// Usage: go run ./scripts/testdata -out <dir> -ws <workspaceName> -existing <existingUsername>

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	excel "github.com/xuri/excelize/v2"
)

const (
	userSheet  = "用户清单"
	histSheet  = "历史文号"
	exampleTag = "EXAMPLE_ROW_MARKER_9F2A"
)

var (
	userHeaders = []string{"用户名称", "用户账号", "所属部门或工作区", "角色"}
	histHeaders = []string{"序号", "完整文号", "发文标题", "申请人名称", "申请人账号", "申请时间", "批准时间"}
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func newBook(sheet string, headers []string, exRows [][]string) *excel.File {
	f := excel.NewFile()
	must(f.SetSheetName("Sheet1", sheet))
	hs, _ := f.NewStyle(&excel.Style{
		Font: &excel.Font{Bold: true, Color: "FFFFFF"},
		Fill: excel.Fill{Type: "pattern", Color: []string{"#2563EB"}, Pattern: 1},
	})
	for i, h := range headers {
		c, _ := excel.CoordinatesToCellName(i+1, 1)
		must(f.SetCellValue(sheet, c, h))
		_ = f.SetCellStyle(sheet, c, c, hs)
	}
	exStyle, _ := f.NewStyle(&excel.Style{Font: &excel.Font{Color: "64748B", Italic: true}})
	commentRows := []int{}
	for r, row := range exRows {
		rowNum := r + 2
		for c, v := range row {
			cell, _ := excel.CoordinatesToCellName(c+1, rowNum)
			must(f.SetCellValue(sheet, cell, v))
			_ = f.SetCellStyle(sheet, cell, cell, exStyle)
		}
		commentRows = append(commentRows, rowNum)
	}
	for _, rn := range commentRows {
		must(f.AddComment(sheet, excel.Comment{
			Cell: "A" + strconv.Itoa(rn), Author: "系统",
			Text:  exampleTag + " 示例数据行，导入前请删除本行（带此批注的行会被系统自动跳过）。",
			Width: 280, Height: 60,
		}))
	}
	return f
}

func appendRows(f *excel.File, sheet string, rows [][]string, startRow int) {
	for i, row := range rows {
		for c, v := range row {
			cell, _ := excel.CoordinatesToCellName(c+1, startRow+i)
			must(f.SetCellValue(sheet, cell, v))
		}
	}
}

func save(f *excel.File, path string) {
	defer f.Close()
	must(f.SaveAs(path))
}

func verifyCreds(file, username string) {
	f, err := excel.OpenFile(file)
	must(err)
	defer f.Close()
	sheets := f.GetSheetList()
	if len(sheets) == 0 {
		panic("no sheets in credentials workbook")
	}
	for _, sh := range sheets {
		rows, err := f.GetRows(sh)
		must(err)
		if len(rows) == 0 {
			continue
		}
		uCol, pCol := -1, -1
		for i, h := range rows[0] {
			hh := strings.TrimSpace(h)
			if strings.Contains(hh, "账号") || strings.Contains(hh, "登录名") {
				uCol = i
			}
			if strings.Contains(hh, "初始密码") || strings.Contains(hh, "密码") {
				pCol = i
			}
		}
		if uCol < 0 || pCol < 0 {
			continue
		}
		for r := 1; r < len(rows); r++ {
			row := rows[r]
			if uCol < len(row) && strings.TrimSpace(row[uCol]) == username {
				pwd := ""
				if pCol < len(row) {
					pwd = strings.TrimSpace(row[pCol])
				}
				out := map[string]any{"found": true, "username": username, "password": pwd, "dataRows": len(rows) - 1, "sheet": sh}
				b, _ := json.Marshal(out)
				fmt.Println(string(b))
				return
			}
		}
	}
	out, _ := json.Marshal(map[string]any{"found": false, "username": username})
	fmt.Println(string(out))
}

func verifyExport(file string) {
	f, err := excel.OpenFile(file)
	must(err)
	defer f.Close()
	sheets := f.GetSheetList()
	res := map[string]any{"sheets": sheets, "headers": []string{}, "dataRows": 0}
	if len(sheets) > 0 {
		rows, err := f.GetRows(sheets[0])
		must(err)
		if len(rows) > 0 {
			trimmed := make([]string, len(rows[0]))
			for i, h := range rows[0] {
				trimmed[i] = strings.TrimSpace(h)
			}
			res["headers"] = trimmed
			res["dataRows"] = len(rows) - 1
		}
	}
	b, _ := json.Marshal(res)
	fmt.Println(string(b))
}

func main() {
	mode := flag.String("mode", "gen", "gen | verify-creds | verify-export")
	file := flag.String("file", "", "xlsx file path for verify modes")
	username := flag.String("username", "", "username to find in credentials workbook")
	outDir := flag.String("out", "artifacts/testdata", "output directory")
	wsName := flag.String("ws", "办公室", "target workspace name")
	existing := flag.String("existing", "admin", "an existing username in system")
	prefix := flag.String("prefix", "湘公〔2024〕", "rendered prefix for history display")
	suffix := flag.String("suffix", "号", "rendered suffix for history display")
	flag.Parse()

	if *mode == "verify-creds" {
		verifyCreds(*file, *username)
		return
	}
	if *mode == "verify-export" {
		verifyExport(*file)
		return
	}

	must(os.MkdirAll(*outDir, 0o755))

	// 1. users-import-mixed.xlsx: 13 real rows (3 pass, 2 warning-super, 8 fail) + 2 commented example rows skipped.
	fu := newBook(userSheet, userHeaders, [][]string{
		{"张三", "zhangsan", *wsName, "普通用户"},
		{"李四", "lisi", *wsName, "工作区管理员"},
	})
	uRows := [][]string{
		{"导入普通甲", "imp_user_a", *wsName, "普通用户"},         // pass
		{"导入普通乙", "imp_user_b", "", ""},                      // pass (no ws, empty role = member)
		{"导入区管", "imp_admin_a", *wsName, "工作区管理员"},      // pass
		{"导入超管", "imp_super_a", "", "超级管理员"},            // warning (super admin, no ws)
		{"导入超管带区", "imp_super_ws", *wsName, "超管"},         // warning (super admin + ws)
		{"", "bad_noname", *wsName, "普通用户"},                   // fail: empty name
		{"短账号", "ab", *wsName, "普通用户"},                     // fail: bad username length
		{"非法角色", "bad_role", *wsName, "超级无敌管理员"},       // fail: invalid role
		{"缺工作区", "bad_nows", "", "工作区管理员"},              // fail: workspace_admin without ws
		{"不存在工作区", "bad_nowhere", "不存在的科室XYZ", "普通用户"}, // fail: workspace not found
		{"重复账号甲", "dup_in_file", *wsName, "普通用户"},        // fail: duplicate in file
		{"重复账号乙", "dup_in_file", *wsName, "普通用户"},        // fail: duplicate in file
		{"冲突账号", *existing, "", "普通用户"},                   // fail: username already exists
	}
	appendRows(fu, userSheet, uRows, 4)
	save(fu, filepath.Join(*outDir, "users-import-mixed.xlsx"))

	// 2. users-race-2rows.xlsx: 2 initially-valid rows to test commit-time conflict + allOrNothing true/false.
	fr := newBook(userSheet, userHeaders, nil)
	appendRows(fr, userSheet, [][]string{
		{"竞态用户甲", "race_u1", *wsName, "普通用户"},
		{"竞态用户乙", "race_u2", *wsName, "普通用户"},
	}, 2)
	save(fr, filepath.Join(*outDir, "users-race-2rows.xlsx"))

	render := func(n string) string { return *prefix + n + *suffix }

	// 3. history-sparse-100-105.xlsx: example rows skipped; real pass seq 100 & 105 (103 placeholders 1..105 except 100,105),
	//    1 fail row (seq 108 with mismatched display).
	fh := newBook(histSheet, histHeaders, [][]string{
		{"34", render("34"), "示例标题一（批注跳过）", "张三", "", "2026-03-01", "2026-03-02"},
		{"35", render("35"), "示例标题二（批注跳过）", "李四", "", "2026-03-05", "2026-03-06"},
	})
	hRows := [][]string{
		{"100", render("100"), "2024年第十号发文原件补录", "历史经办甲", "", "2024-01-10", "2024-01-11"},
		{"105", render("105"), "2024年第一〇五号发文原件补录", "历史经办乙", "", "2024-02-05", "2024-02-06"},
		{"108", render("999"), "文号不匹配的错误行（应预校验失败且永不导入）", "历史经办丙", "", "2024-03-01", "2024-03-02"},
	}
	appendRows(fh, histSheet, hRows, 4)
	save(fh, filepath.Join(*outDir, "history-sparse-100-105.xlsx"))

	// 4. history-patch-101.xlsx: backfill previously-placeholder seq 101 (no example rows).
	fp := newBook(histSheet, histHeaders, nil)
	appendRows(fp, histSheet, [][]string{
		{"101", render("101"), "补录断档第一〇一号文件", "补录人", "", "2024-01-12", "2024-01-12"},
	}, 2)
	save(fp, filepath.Join(*outDir, "history-patch-101.xlsx"))

	// 5. history-big-1000.xlsx for scale test (seq 3000..3999 in a separate dedicated template, 1000 rows).
	fb := newBook(histSheet, histHeaders, nil)
	bRows := make([][]string, 1000)
	for i := 0; i < 1000; i++ {
		seq := strconv.Itoa(3000 + i)
		bRows[i] = []string{seq, render(seq), fmt.Sprintf("批量历史文件第 %d 号", 3000+i), "批量归档员", "", "2024-06-01", "2024-06-02"}
	}
	appendRows(fb, histSheet, bRows, 2)
	save(fb, filepath.Join(*outDir, "history-big-1000.xlsx"))

	fmt.Println("Generated 5 xlsx fixtures in " + *outDir)
}
