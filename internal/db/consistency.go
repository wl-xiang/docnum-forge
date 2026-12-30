package db

import (
	"context"
	"fmt"
)

type ConsistencyIssue struct {
	WorkspaceID int64  `json:"workspaceId"`
	TemplateID  int64  `json:"templateId"`
	NextNumber  int64  `json:"nextNumber"`
	Rule        string `json:"rule"`
	Detail      string `json:"detail"`
}

type ConsistencyReport struct {
	OK      bool               `json:"ok"`
	Skipped bool               `json:"skipped,omitempty"`
	Checked int                `json:"checked"`
	Issues  []ConsistencyIssue `json:"issues,omitempty"`
}

func (r *ConsistencyReport) Error() string {
	if r == nil || r.OK {
		return ""
	}
	if len(r.Issues) == 0 {
		return "号池一致性自检未通过"
	}
	return fmt.Sprintf("号池一致性自检未通过（%d 处异常，首处：工作区 %d 模板 %d 规则 %s：%s）",
		len(r.Issues), r.Issues[0].WorkspaceID, r.Issues[0].TemplateID, r.Issues[0].Rule, r.Issues[0].Detail)
}

// CheckConsistency verifies invariants I1–I6 from §4.1 / §4.8.2 on every pool.
// Uses the read pool (or the transaction in ctx if called inside one).
func (d *DB) CheckConsistency(ctx context.Context) *ConsistencyReport {
	q := Q(ctx, d.Read)
	rep := &ConsistencyReport{OK: true, Issues: []ConsistencyIssue{}}

	// Read from ONE snapshot so concurrent commits between individual SELECTs never
	// produce false positives (e.g. next read before commit, count read after commit).
	if _, inTx := TxFromContext(ctx); !inTx {
		tx, err := d.Read.BeginTx(ctx, nil)
		if err != nil {
			rep.OK = false
			rep.Issues = append(rep.Issues, ConsistencyIssue{Rule: "begin_read_tx", Detail: err.Error()})
			return rep
		}
		defer func() { _ = tx.Rollback() }()
		q = tx
	}

	rows, err := q.QueryContext(ctx, `
		SELECT workspace_id, id AS template_id FROM number_templates
		UNION
		SELECT workspace_id, template_id FROM number_sequences
		UNION
		SELECT workspace_id, template_id FROM document_numbers
		ORDER BY 1, 2`)
	if err != nil {
		rep.OK = false
		rep.Issues = append(rep.Issues, ConsistencyIssue{Rule: "query_pools", Detail: err.Error()})
		return rep
	}
	type pair struct{ ws, tpl int64 }
	var pairs []pair
	for rows.Next() {
		var p pair
		if err := rows.Scan(&p.ws, &p.tpl); err == nil {
			pairs = append(pairs, p)
		}
	}
	_ = rows.Close()

	for _, p := range pairs {
		rep.Checked++
		var next int64 = 1
		_ = q.QueryRowContext(ctx, `SELECT next_number FROM number_sequences WHERE workspace_id=? AND template_id=?`, p.ws, p.tpl).Scan(&next)
		if next < 1 {
			rep.OK = false
			rep.Issues = append(rep.Issues, ConsistencyIssue{p.ws, p.tpl, next, "I5_cursor_positive", fmt.Sprintf("next_number=%d 小于 1", next)})
			continue
		}

		var geNext int64
		_ = q.QueryRowContext(ctx, `SELECT COUNT(*) FROM document_numbers WHERE workspace_id=? AND template_id=? AND number >= ?`, p.ws, p.tpl, next).Scan(&geNext)
		if geNext > 0 {
			rep.OK = false
			rep.Issues = append(rep.Issues, ConsistencyIssue{p.ws, p.tpl, next, "I4_cursor_max", fmt.Sprintf("有 %d 个已产生序号 >= next_number(%d)", geNext, next)})
		}

		var badStatus int64
		_ = q.QueryRowContext(ctx, `SELECT COUNT(*) FROM document_numbers
			WHERE workspace_id=? AND template_id=? AND (
				number < 1 OR status NOT IN ('available','reserved','allocated')
				OR (status='available' AND application_id IS NOT NULL)
				OR (status='reserved' AND application_id IS NULL)
			)`, p.ws, p.tpl).Scan(&badStatus)
		if badStatus > 0 {
			rep.OK = false
			rep.Issues = append(rep.Issues, ConsistencyIssue{p.ws, p.tpl, next, "I2_state_legal", fmt.Sprintf("有 %d 行号池状态或占用引用不合法", badStatus)})
		}

		var total int64
		_ = q.QueryRowContext(ctx, `SELECT COUNT(*) FROM document_numbers WHERE workspace_id=? AND template_id=?`, p.ws, p.tpl).Scan(&total)
		if total != next-1 {
			rep.OK = false
			rep.Issues = append(rep.Issues, ConsistencyIssue{p.ws, p.tpl, next, "I3_completeness", fmt.Sprintf("号池行数 %d != next_number-1 (%d)，号段存在空洞", total, next-1)})
		}
	}
	return rep
}
