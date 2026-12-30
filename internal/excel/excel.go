package excel

import (
	"bytes"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	excel "github.com/xuri/excelize/v2"

	"github.com/wl-xiang/docnum-forge/internal/model"
)

const (
	ExampleMarker = "EXAMPLE_ROW_MARKER_9F2A"
	UserSheetName = "用户清单"
	HistSheetName = "历史文号"
)

var (
	UserHeaders = []string{"用户名称", "用户账号", "所属部门或工作区", "角色"}
	HistHeaders = []string{"序号", "完整文号", "发文标题", "申请人名称", "申请人账号", "申请时间", "批准时间"}
)

func headerStyle(f *excel.File) int {
	id, _ := f.NewStyle(&excel.Style{
		Font:      &excel.Font{Bold: true, Color: "FFFFFF", Size: 11},
		Fill:      excel.Fill{Type: "pattern", Color: []string{"#2563EB"}, Pattern: 1},
		Alignment: &excel.Alignment{Horizontal: "center", Vertical: "center"},
	})
	return id
}

func exampleStyle(f *excel.File) int {
	id, _ := f.NewStyle(&excel.Style{
		Font:      &excel.Font{Color: "64748B", Italic: true},
		Alignment: &excel.Alignment{Vertical: "center"},
	})
	return id
}

func titleStyle(f *excel.File) int {
	id, _ := f.NewStyle(&excel.Style{
		Font: &excel.Font{Bold: true, Size: 12, Color: "1E293B"},
	})
	return id
}

func addExampleComments(f *excel.File, sheet string, rows []int) {
	for _, r := range rows {
		col, _ := excel.ColumnNumberToName(1)
		_ = f.AddComment(sheet, excel.Comment{
			Cell:   col + strconv.Itoa(r),
			Author: "系统",
			Text:   ExampleMarker + " 示例数据行，导入前请删除本行（带此批注的行会被系统自动跳过）。",
			Width:  280,
			Height: 60,
		})
	}
}

func BuildUserTemplate() ([]byte, error) {
	f := excel.NewFile()
	defer f.Close()
	sheet := UserSheetName
	if err := f.SetSheetName("Sheet1", sheet); err != nil {
		return nil, err
	}
	hs := headerStyle(f)
	es := exampleStyle(f)
	for i, h := range UserHeaders {
		cell, _ := excel.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheet, cell, h)
		_ = f.SetCellStyle(sheet, cell, cell, hs)
	}
	samples := [][]string{
		{"张三", "zhangsan", "办公室", "普通用户"},
		{"李四", "lisi", "法制科", "工作区管理员"},
	}
	for r, row := range samples {
		for c, v := range row {
			cell, _ := excel.CoordinatesToCellName(c+1, r+2)
			_ = f.SetCellValue(sheet, cell, v)
			_ = f.SetCellStyle(sheet, cell, cell, es)
		}
	}
	addExampleComments(f, sheet, []int{2, 3})
	widths := []float64{20, 24, 28, 24}
	for i, w := range widths {
		col, _ := excel.ColumnNumberToName(i + 1)
		_ = f.SetColWidth(sheet, col, col, w)
	}

	info := "填写说明"
	_, _ = f.NewSheet(info)
	lines := []string{
		"1. 用户名称：必填，1–50 字符，自动去除首尾空格。",
		"2. 用户账号：必填，4–32 位，仅允许字母、数字、下划线、点、中划线，不区分大小写（统一转小写）。",
		"3. 所属部门或工作区：选填。填写时必须与系统中【启用中】的工作区名称一致（首尾空格自动去除）。留空则只创建账号、不加入任何工作区。",
		"4. 角色：选填，可填「超级管理员 / 超管 / super_admin」「工作区管理员 / 部门管理员 / admin」「普通用户 / 成员」，留空视为普通用户。",
		"5. 选择「工作区管理员」时必须填写工作区；选择「超级管理员」可不填工作区，如填写工作区则同时加入该工作区。",
		"6. 请勿修改表头或删除列；「用户清单」中的灰色示例行已带批注，系统会自动跳过，但建议仍手动删除。",
		"7. 单文件最多 2000 行数据。预校验后只有「通过 / 警告」的行会被导入，「失败」行会被跳过。",
		"8. 初始密码默认由系统为每个账号随机生成，导入成功后请下载凭证清单妥善分发；也可在确认导入时统一指定初始密码。",
	}
	_ = f.SetCellStyle(info, "A1", "A1", titleStyle(f))
	for i, s := range lines {
		cell, _ := excel.CoordinatesToCellName(1, i+1)
		_ = f.SetCellValue(info, cell, s)
	}
	_ = f.SetColWidth(info, "A", "A", 115)

	buf, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func BuildHistoryTemplate(templateName string, blocks []model.Block, padWidth int) ([]byte, error) {
	f := excel.NewFile()
	defer f.Close()
	sheet := HistSheetName
	_ = f.SetSheetName("Sheet1", sheet)
	hs := headerStyle(f)
	es := exampleStyle(f)
	for i, h := range HistHeaders {
		cell, _ := excel.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheet, cell, h)
		_ = f.SetCellStyle(sheet, cell, cell, hs)
	}
	samples := [][]string{
		{"34", model.RenderBlocks(blocks, 34, padWidth), "关于开展安全生产大检查的通知", "张三", "", "2026-03-01", "2026-03-02"},
		{"35", model.RenderBlocks(blocks, 35, padWidth), "关于印发年度工作要点的通知", "李四", "", "2026-03-05", "2026-03-06"},
	}
	for r, row := range samples {
		for c, v := range row {
			cell, _ := excel.CoordinatesToCellName(c+1, r+2)
			_ = f.SetCellValue(sheet, cell, v)
			_ = f.SetCellStyle(sheet, cell, cell, es)
		}
	}
	addExampleComments(f, sheet, []int{2, 3})
	widths := []float64{12, 30, 42, 18, 20, 24, 24}
	for i, w := range widths {
		col, _ := excel.ColumnNumberToName(i + 1)
		_ = f.SetColWidth(sheet, col, col, w)
	}

	info := "填写说明"
	_, _ = f.NewSheet(info)
	pattern := model.RenderPreviewString(blocks, "□")
	lines := []string{
		"目标模板：" + templateName + "（文号格式：" + pattern + "）",
		"1. 序号：必填，正整数，1–999999。必须与线下实际签发序号一致。",
		"2. 完整文号：选填，若填写必须等于「目标模板 + 序号」的渲染结果，用于交叉核对。",
		"3. 发文标题：必填，1–200 字符。",
		"4. 申请人名称：必填，1–50 字符，自由文本，不要求系统内存在同名用户。",
		"5. 申请人账号：选填，若填写必须是系统中已存在的登录账号（不区分大小写），留空则不关联用户账号。",
		"6. 申请时间：选填，格式 yyyy-MM-dd 或 yyyy-MM-dd HH:mm:ss（也支持 Excel 日期单元格），留空取导入时刻。",
		"7. 批准时间：选填，格式同申请时间；若填写必须 ≥ 申请时间。建议申请时间与批准时间都填写。",
		"8. 文件内不得包含模板 ID 列，导入目标由页面上当前选中的模板唯一确定。",
		"9. 已存在于号池中的序号（含待审核占用与回池可用号）一律拒绝覆盖。",
		"10. 单文件上限 5000 行；归档模板不可导入，需先取消归档。灰色示例行会自动跳过。",
	}
	_ = f.SetCellStyle(info, "A1", "A1", titleStyle(f))
	for i, s := range lines {
		cell, _ := excel.CoordinatesToCellName(1, i+1)
		_ = f.SetCellValue(info, cell, s)
	}
	_ = f.SetColWidth(info, "A", "A", 115)

	buf, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func readSheet(r io.Reader, preferredSheet string, expected []string, maxRows int) ([][]string, []int, int, error) {
	data, err := io.ReadAll(io.LimitReader(r, 32<<20))
	if err != nil {
		return nil, nil, 0, model.BadRequest("读取上传文件失败")
	}
	if len(data) == 0 {
		return nil, nil, 0, model.BadRequest("上传文件为空")
	}
	f, err := excel.OpenReader(bytes.NewReader(data))
	if err != nil {
		return nil, nil, 0, model.BadRequest("文件不是有效的 .xlsx 工作簿，请下载系统模板填写（不支持 CSV）")
	}
	defer f.Close()

	sheets := f.GetSheetList()
	if len(sheets) == 0 {
		return nil, nil, 0, model.BadRequest("工作簿中没有工作表")
	}
	sheet := sheets[0]
	for _, s := range sheets {
		if s == preferredSheet {
			sheet = s
			break
		}
	}

	// Comment-marked sample rows.
	skippedRows := map[int]bool{}
	if comments, err := f.GetComments(sheet); err == nil {
		for _, c := range comments {
			if strings.Contains(c.Text, ExampleMarker) {
				_, rn, err := excel.CellNameToCoordinates(c.Cell)
				if err == nil {
					skippedRows[rn] = true
				}
			}
		}
	}

	rows, err := f.GetRows(sheet, excel.Options{RawCellValue: true})
	if err != nil {
		return nil, nil, 0, model.BadRequest("解析工作表失败：" + err.Error())
	}
	if len(rows) < 1 {
		return nil, nil, 0, model.BadRequest("工作表为空，请按模板填写")
	}
	// Header validation: each expected header must match (trimmed).
	for i, h := range expected {
		if i >= len(rows[0]) || strings.TrimSpace(rows[0][i]) != h {
			return nil, nil, 0, model.BadRequest(fmt.Sprintf("文件表头不正确：第 %d 列应为「%s」，请下载最新导入模板", i+1, h))
		}
	}

	var out [][]string
	var rowNums []int
	skippedExamples := 0
	for idx := 1; idx < len(rows); idx++ {
		excelRow := idx + 1
		vals := make([]string, len(expected))
		nonEmpty := false
		for c := 0; c < len(expected); c++ {
			if c < len(rows[idx]) {
				vals[c] = strings.TrimSpace(rows[idx][c])
				if vals[c] != "" {
					nonEmpty = true
				}
			}
		}
		if !nonEmpty {
			continue
		}
		if skippedRows[excelRow] {
			skippedExamples++
			continue
		}
		out = append(out, vals)
		rowNums = append(rowNums, excelRow)
		if len(out) > maxRows {
			return nil, nil, 0, model.BadRequest(fmt.Sprintf("单文件数据行数超过上限 %d 行，请拆分文件后再导入", maxRows))
		}
	}
	if len(out) == 0 {
		return nil, nil, 0, model.BadRequest("没有可导入的数据行（如仅包含示例行，请先填写实际数据）")
	}
	return out, rowNums, skippedExamples, nil
}

func ParseUserRows(r io.Reader) (rows []model.UserPreviewRow, skipped int, err error) {
	vals, nums, sk, err := readSheet(r, UserSheetName, UserHeaders, 2000)
	if err != nil {
		return nil, 0, err
	}
	out := make([]model.UserPreviewRow, len(vals))
	for i, v := range vals {
		out[i] = model.UserPreviewRow{
			Row:         nums[i],
			DisplayName: v[0],
			Username:    model.NormalizeUsername(v[1]),
			Workspace:   v[2],
			RoleInput:   v[3],
		}
	}
	return out, sk, nil
}

func ParseHistoryRows(r io.Reader) ([]string, []model.HistoryPreviewRow, int, error) {
	// Return raw column slices per row via strings: raw seq at index 0 etc.
	vals, nums, sk, err := readSheet(r, HistSheetName, HistHeaders, 5000)
	if err != nil {
		return nil, nil, 0, err
	}
	rawSeqs := make([]string, len(vals))
	out := make([]model.HistoryPreviewRow, len(vals))
	for i, v := range vals {
		rawSeqs[i] = v[0]
		out[i] = model.HistoryPreviewRow{
			Row:           nums[i],
			Seq:           0,
			SeqValid:      false,
			Display:       v[1],
			Title:         v[2],
			ApplicantName: v[3],
			ApplicantAcct: model.NormalizeUsername(v[4]),
			AppliedRaw:    v[5],
			ApprovedRaw:   v[6],
		}
	}
	return rawSeqs, out, sk, nil
}

func ParseSeq(raw string) (int64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}
	// Accept plain integer or integral decimal like "34.0" produced by numeric cells.
	if i, err := strconv.ParseInt(s, 10, 64); err == nil {
		if i >= 1 && i <= 999999 {
			return i, true
		}
		return i, false
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || math.Trunc(f) != f || f < 1 || f > 999999 {
		return 0, false
	}
	return int64(f), true
}

func ParseTimeValue(raw string, fallback time.Time, loc *time.Location) (string, bool, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return fallback.UTC().Format(time.RFC3339), false, nil
	}
	// Excel serial date?
	if f, err := strconv.ParseFloat(s, 64); err == nil && f > 20000 && f < 80000 {
		t, err := excel.ExcelDateToTime(f, false)
		if err == nil {
			// Excel serial times are naive wall-clock values; reinterpret in configured timezone.
			wall := time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, loc)
			return wall.UTC().Format(time.RFC3339), true, nil
		}
	}
	layoutsLocal := []string{"2006-01-02 15:04:05", "2006-01-02", "2006/01/02 15:04:05", "2006/01/02", "2006-01-02 15:04"}
	for _, layout := range layoutsLocal {
		if t, err := time.ParseInLocation(layout, s, loc); err == nil {
			return t.UTC().Format(time.RFC3339), true, nil
		}
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC().Format(time.RFC3339), true, nil
	}
	return "", false, model.BadRequest("时间格式不正确：「" + s + "」，请使用 yyyy-MM-dd 或 yyyy-MM-dd HH:mm:ss")
}

func FormatLocal(utcStr string, loc *time.Location) string {
	if utcStr == "" {
		return ""
	}
	t, err := time.Parse(time.RFC3339, utcStr)
	if err != nil {
		return utcStr
	}
	return t.In(loc).Format("2006-01-02 15:04:05")
}

func writeSimpleTable(sheetName string, headers []string, rows [][]any, widths []float64) ([]byte, error) {
	f := excel.NewFile()
	defer f.Close()
	_ = f.SetSheetName("Sheet1", sheetName)
	hs := headerStyle(f)
	for i, h := range headers {
		cell, _ := excel.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheetName, cell, h)
		_ = f.SetCellStyle(sheetName, cell, cell, hs)
	}
	for r, row := range rows {
		for c, v := range row {
			if v == nil {
				continue
			}
			cell, _ := excel.CoordinatesToCellName(c+1, r+2)
			_ = f.SetCellValue(sheetName, cell, v)
		}
	}
	for i, w := range widths {
		col, _ := excel.ColumnNumberToName(i + 1)
		_ = f.SetColWidth(sheetName, col, col, w)
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func resultLabel(r string) string {
	switch r {
	case "pass":
		return "通过"
	case "warning":
		return "警告（可导入）"
	case "fail":
		return "失败（跳过）"
	}
	return r
}

func BuildUserPreviewReportXLSX(p *model.UserImportPreview) ([]byte, error) {
	var rows [][]any
	for _, r := range p.Rows {
		rows = append(rows, []any{r.Row, r.DisplayName, r.Username, r.Workspace, r.RoleInput, resultLabel(r.Result), r.Message})
	}
	return writeSimpleTable("预校验报告", []string{"行号", "用户名称", "用户账号", "工作区", "角色", "结果", "说明"},
		rows, []float64{10, 20, 24, 26, 20, 20, 70})
}

func BuildHistoryReportXLSX(p *model.HistoryImportPreview) ([]byte, error) {
	var rows [][]any
	for _, r := range p.Rows {
		rows = append(rows, []any{r.Row, r.Seq, r.Display, r.Title, r.ApplicantName, r.ApplicantAcct, resultLabel(r.Result), r.Message})
	}
	return writeSimpleTable("历史预校验报告",
		[]string{"Excel行号", "序号", "完整文号", "发文标题", "申请人名称", "申请人账号", "结果", "说明"},
		rows, []float64{10, 10, 28, 40, 18, 18, 20, 70})
}

func BuildCredentialsXLSX(creds []model.ImportedCredential) ([]byte, error) {
	var rows [][]any
	for _, c := range creds {
		rows = append(rows, []any{c.Username, c.DisplayName, c.InitialPassword})
	}
	return writeSimpleTable("导入账号凭证", []string{"用户账号", "用户名称", "初始密码"}, rows, []float64{28, 24, 28})
}

// StreamExporter streams rows into an .xlsx file on disk using excelize StreamWriter.
type StreamExporter struct {
	f      *excel.File
	sw     *excel.StreamWriter
	sheet  string
	path   string
	rowIdx int
	widths []float64
}

func NewStreamExporter(sheetName, path string, headers []string, widths []float64) (*StreamExporter, error) {
	f := excel.NewFile()
	_ = f.SetSheetName("Sheet1", sheetName)
	sw, err := f.NewStreamWriter(sheetName)
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	for i, w := range widths {
		_ = sw.SetColWidth(i+1, i+1, w)
	}
	hs, _ := f.NewStyle(&excel.Style{
		Font: &excel.Font{Bold: true, Color: "FFFFFF"},
		Fill: excel.Fill{Type: "pattern", Color: []string{"#2563EB"}, Pattern: 1},
	})
	_ = sw.SetRow("A1", headersToCells(headers, hs))
	return &StreamExporter{f: f, sw: sw, sheet: sheetName, path: path, rowIdx: 1, widths: widths}, nil
}

func headersToCells(headers []string, styleID int) []interface{} {
	cells := make([]interface{}, len(headers))
	for i, h := range headers {
		cells[i] = excel.Cell{StyleID: styleID, Value: h}
	}
	return cells
}

func (s *StreamExporter) AddStrings(values []string) error {
	s.rowIdx++
	coord, _ := excel.CoordinatesToCellName(1, s.rowIdx)
	vals := make([]interface{}, len(values))
	for i, v := range values {
		vals[i] = excel.Cell{Value: v}
	}
	return s.sw.SetRow(coord, vals)
}

func (s *StreamExporter) Close(save bool) error {
	if s.f == nil {
		return nil
	}
	defer func() {
		_ = s.f.Close()
		s.f = nil
	}()
	if err := s.sw.Flush(); err != nil {
		_ = s.f.Close()
		return err
	}
	if !save {
		return nil
	}
	if err := s.f.SaveAs(s.path); err != nil {
		return err
	}
	return nil
}
