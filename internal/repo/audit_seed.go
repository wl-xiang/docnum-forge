package repo

import (
	"context"
	"strings"

	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

func PendingByNumbers(ctx context.Context, q db.Querier, wsID, tplID int64, numbers []int64) (map[int64]model.Application, error) {
	out := map[int64]model.Application{}
	for start := 0; start < len(numbers); start += 400 {
		end := start + 400
		if end > len(numbers) {
			end = len(numbers)
		}
		ph, args := inClauseInts(numbers[start:end])
		rows, err := q.QueryContext(ctx, `SELECT id, number, applicant_name, title FROM applications
			WHERE workspace_id=? AND template_id=? AND status='pending' AND number IN (`+ph+`)`,
			append([]any{wsID, tplID}, args...)...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, num int64
			var a model.Application
			if err := rows.Scan(&id, &num, &a.ApplicantName, &a.Title); err != nil {
				_ = rows.Close()
				return nil, err
			}
			a.ID = id
			a.Number = num
			out[num] = a
		}
		_ = rows.Close()
	}
	return out, nil
}

func InsertAllocatedNumber(ctx context.Context, q db.Querier, wsID, tplID, number int64, reservedBy *int64, reservedAt, allocatedAt, createdAt string) (int64, error) {
	res, err := q.ExecContext(ctx, `INSERT INTO document_numbers
		(workspace_id, template_id, number, status, application_id, reserved_by, reserved_at, allocated_at, created_at)
		VALUES (?, ?, ?, 'allocated', NULL, ?, ?, ?, ?)`,
		wsID, tplID, number, reservedBy, reservedAt, allocatedAt, createdAt)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

type AuditFilter struct {
	From        string
	To          string
	ActorID     *int64
	ActorKw     string
	WorkspaceID *int64
	Action      string
	Category    string
	TargetType  string
	TargetID    *int64
	Keyword     string
	Page        int
	PageSize    int
}

func buildAuditWhere(f AuditFilter) (string, []any) {
	var w []string
	var args []any
	if f.From != "" {
		w = append(w, `l.created_at >= ?`)
		args = append(args, f.From)
	}
	if f.To != "" {
		w = append(w, `l.created_at <= ?`)
		args = append(args, f.To)
	}
	if f.ActorID != nil {
		w = append(w, `l.actor_id = ?`)
		args = append(args, *f.ActorID)
	}
	if f.ActorKw != "" {
		like := "%" + escapeLike(f.ActorKw) + "%"
		w = append(w, `(COALESCE(u.username,'') LIKE ? ESCAPE '\' OR COALESCE(u.display_name,'') LIKE ? ESCAPE '\')`)
		args = append(args, like, like)
	}
	if f.WorkspaceID != nil {
		w = append(w, `l.workspace_id = ?`)
		args = append(args, *f.WorkspaceID)
	}
	if f.Action != "" {
		w = append(w, `l.action = ?`)
		args = append(args, f.Action)
	}
	if f.Category != "" {
		w = append(w, `l.action LIKE ?`)
		args = append(args, f.Category+".%")
	}
	if f.TargetType != "" {
		w = append(w, `l.target_type = ?`)
		args = append(args, f.TargetType)
	}
	if f.TargetID != nil {
		w = append(w, `l.target_id = ?`)
		args = append(args, *f.TargetID)
	}
	if f.Keyword != "" {
		w = append(w, `l.detail LIKE ? ESCAPE '\'`)
		args = append(args, "%"+escapeLike(f.Keyword)+"%")
	}
	if len(w) == 0 {
		return "", nil
	}
	return " WHERE " + strings.Join(w, " AND "), args
}

const auditSelect = `
	SELECT l.id, l.workspace_id, COALESCE(w.name, ''), l.actor_id, COALESCE(u.display_name, COALESCE(u.username, '')),
		l.action, l.target_type, l.target_id, l.detail, l.ip, l.created_at
	FROM audit_logs l
	LEFT JOIN users u ON u.id = l.actor_id
	LEFT JOIN workspaces w ON w.id = l.workspace_id`

func scanAudit(rows interface{ Scan(...any) error }) (*model.AuditLog, error) {
	var a model.AuditLog
	if err := rows.Scan(&a.ID, &a.WorkspaceID, &a.WorkspaceName, &a.ActorID, &a.ActorName, &a.Action, &a.TargetType, &a.TargetID, &a.Detail, &a.IP, &a.CreatedAt); err != nil {
		return nil, err
	}
	return &a, nil
}

func ListAuditLogs(ctx context.Context, q db.Querier, f AuditFilter) ([]model.AuditLog, int64, error) {
	cond, args := buildAuditWhere(f)
	var total int64
	if err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id`+cond, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	p, ps := normPage(f.Page, f.PageSize)
	qargs := append(append([]any{}, args...), ps, (p-1)*ps)
	rows, err := q.QueryContext(ctx, auditSelect+cond+` ORDER BY l.id DESC LIMIT ? OFFSET ?`, qargs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []model.AuditLog{}
	for rows.Next() {
		a, err := scanAudit(rows)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, *a)
	}
	return out, total, rows.Err()
}

func IterateAuditLogs(ctx context.Context, q db.Querier, f AuditFilter, yield func(*model.AuditLog) error) (int64, error) {
	cond, args := buildAuditWhere(f)
	rows, err := q.QueryContext(ctx, auditSelect+cond+` ORDER BY l.id DESC`, args...)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var n int64
	for rows.Next() {
		a, err := scanAudit(rows)
		if err != nil {
			return n, err
		}
		if err := yield(a); err != nil {
			return n, err
		}
		n++
	}
	return n, rows.Err()
}

func CountAuditOlderThan(ctx context.Context, q db.Querier, beforeUTC string) (int64, error) {
	var n int64
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_logs WHERE created_at < ?`, beforeUTC).Scan(&n)
	return n, err
}

func DeleteAuditOlderThan(ctx context.Context, q db.Querier, beforeUTC string) (int64, error) {
	res, err := q.ExecContext(ctx, `DELETE FROM audit_logs WHERE created_at < ?`, beforeUTC)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func IterateAuditOlderThan(ctx context.Context, q db.Querier, beforeUTC string, yield func(*model.AuditLog) error) (int64, error) {
	rows, err := q.QueryContext(ctx, auditSelect+` WHERE l.created_at < ? ORDER BY l.id ASC`, beforeUTC)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var n int64
	for rows.Next() {
		a, err := scanAudit(rows)
		if err != nil {
			return n, err
		}
		if err := yield(a); err != nil {
			return n, err
		}
		n++
	}
	return n, rows.Err()
}

// Seed purge helpers — delete strictly by explicit ID lists.

func DeleteApplicationsByIDs(ctx context.Context, q db.Querier, ids []int64) (int64, error) {
	return execDeleteIn(ctx, q, `applications`, ids)
}

func DeleteNumbersByTemplates(ctx context.Context, q db.Querier, tplIDs []int64) (int64, error) {
	if len(tplIDs) == 0 {
		return 0, nil
	}
	var total int64
	for s := 0; s < len(tplIDs); s += 300 {
		e := minIntRepo(s+300, len(tplIDs))
		ph, args := inClauseInts(tplIDs[s:e])
		res, err := q.ExecContext(ctx, `DELETE FROM document_numbers WHERE template_id IN (`+ph+`)`, args...)
		if err != nil {
			return total, err
		}
		n, _ := res.RowsAffected()
		total += n
	}
	return total, nil
}

func DeleteSequencesByTemplates(ctx context.Context, q db.Querier, tplIDs []int64) (int64, error) {
	if len(tplIDs) == 0 {
		return 0, nil
	}
	ph, args := inClauseInts(tplIDs)
	res, err := q.ExecContext(ctx, `DELETE FROM number_sequences WHERE template_id IN (`+ph+`)`, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func DeleteTemplatesByIDs(ctx context.Context, q db.Querier, ids []int64) (int64, error) {
	return execDeleteIn(ctx, q, `number_templates`, ids)
}

func DeleteMembersByWorkspaceAndUsers(ctx context.Context, q db.Querier, wsIDs, userIDs []int64) (int64, error) {
	if len(wsIDs) == 0 || len(userIDs) == 0 {
		return 0, nil
	}
	ph, args := inClauseInts(wsIDs)
	ph2, args2 := inClauseInts(userIDs)
	res, err := q.ExecContext(ctx, `DELETE FROM workspace_members WHERE workspace_id IN (`+ph+`) AND user_id IN (`+ph2+`)`, append(args, args2...)...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func DeleteWorkspacesByIDs(ctx context.Context, q db.Querier, ids []int64) (int64, error) {
	return execDeleteIn(ctx, q, `workspaces`, ids)
}

func DeleteUsersByIDs(ctx context.Context, q db.Querier, ids []int64) (int64, error) {
	return execDeleteIn(ctx, q, `users`, ids)
}

func execDeleteIn(ctx context.Context, q db.Querier, table string, ids []int64) (int64, error) {
	var total int64
	for s := 0; s < len(ids); s += 300 {
		e := minIntRepo(s+300, len(ids))
		ph, args := inClauseInts(ids[s:e])
		res, err := q.ExecContext(ctx, `DELETE FROM `+table+` WHERE id IN (`+ph+`)`, args...)
		if err != nil {
			return total, err
		}
		n, _ := res.RowsAffected()
		total += n
	}
	return total, nil
}

func minIntRepo(a, b int) int {
	if a < b {
		return a
	}
	return b
}
