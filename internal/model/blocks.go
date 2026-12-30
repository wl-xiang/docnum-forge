package model

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

type Block struct {
	Type  string `json:"type"`
	Value string `json:"value,omitempty"`
}

var yearRe = regexp.MustCompile(`^\d{4}$`)

// ValidateBlocks checks template block constraints from §3.5.2 and returns Chinese messages.
func ValidateBlocks(blocks []Block) []string {
	var errs []string
	if len(blocks) < 1 || len(blocks) > 50 {
		errs = append(errs, fmt.Sprintf("模板块数量必须在 1–50 之间，当前为 %d 个。", len(blocks)))
	}
	numberCount := 0
	var textAll strings.Builder
	for i, b := range blocks {
		switch b.Type {
		case "text":
			if RuneLen(b.Value) > 100 {
				errs = append(errs, fmt.Sprintf("第 %d 个文本块长度不能超过 100 字符（当前 %d 字符）。", i+1, RuneLen(b.Value)))
			}
			textAll.WriteString(b.Value)
		case "year":
			if !yearRe.MatchString(b.Value) {
				errs = append(errs, fmt.Sprintf("第 %d 个年份块必须是 4 位数字，当前为「%s」。", i+1, b.Value))
			}
		case "number":
			numberCount++
		default:
			errs = append(errs, fmt.Sprintf("第 %d 个块类型「%s」不合法（仅支持 text、year、number）。", i+1, b.Type))
		}
	}
	if numberCount != 1 {
		errs = append(errs, fmt.Sprintf("模板中必须有且只有一个「序号」块，当前有 %d 个。", numberCount))
	}
	if strings.TrimSpace(textAll.String()) == "" {
		errs = append(errs, "模板至少需要包含一个非空文本块，不能只由序号组成。")
	}
	return errs
}

// RenderBlocks concatenates text/year values and substitutes the formatted number.
// Pure string concatenation, no expression evaluation. padWidth=0 means no padding.
func RenderBlocks(blocks []Block, number int64, padWidth int) string {
	var b strings.Builder
	for _, blk := range blocks {
		switch blk.Type {
		case "text", "year":
			b.WriteString(blk.Value)
		case "number":
			if padWidth > 0 {
				b.WriteString(fmt.Sprintf("%0*d", padWidth, number))
			} else {
				b.WriteString(strconv.FormatInt(number, 10))
			}
		}
	}
	return b.String()
}

// RenderPreviewString renders blocks with a placeholder string (e.g. "?" or sample number).
func RenderPreviewString(blocks []Block, numberText string) string {
	var b strings.Builder
	for _, blk := range blocks {
		if blk.Type == "number" {
			b.WriteString(numberText)
		} else {
			b.WriteString(blk.Value)
		}
	}
	return b.String()
}

func EncodeBlocks(blocks []Block) string {
	raw, _ := json.Marshal(blocks)
	return string(raw)
}

func DecodeBlocks(raw string) ([]Block, error) {
	var blocks []Block
	if err := json.Unmarshal([]byte(raw), &blocks); err != nil {
		return nil, fmt.Errorf("模板块结构解析失败: %w", err)
	}
	return blocks, nil
}
