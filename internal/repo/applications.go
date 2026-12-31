package repo

import (
	"context"
	"database/sql"
	"strings"

	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

const appSelect = `
	SELECT a.id, a.workspace_id, a.template_id, COALESCE(nt.name, ''), a.number,
		a.title, a.remark, a.void_reason, a.applicant_id, a.applicant_name, COALESCE(au.username, ''),
		a.display_snapshot, a.blocks_snapshot, a.status, a.review_comment, a.reviewed_by, COALESCE(ru.display_name, ''),
		a.reviewed_at, a.applied_at, a.is_imported, COALESCE(a.idempotency_key, ''), a.created_at, a.updated_at, a.seed_batch_id
	FROM applications a
	LEFT JOIN number_templates nt ON nt.id = a.template_id AND nt.workspace_id = a.workspace_id
	LEFT JOIN users au ON au.id = a.applicant_id
	LEFT JOIN users ru ON ru.id = a.reviewed_by`

func scanApp(sc interface{ Scan(...any) error }) (*model.Application, error) {
	var a model.Application
	var imp int
	var seed sql.NullInt64
	if err := sc.Scan(&a.ID, &a.WorkspaceID, &a.TemplateID, &a.Template.Name, &a.Number,
		&a.Title, &a.Remark, &a.VoidReason, &a.ApplicantID, &a.ApplicantName, &a.ApplicantAcct,
		&a.Display, &a.BlocksSnapshot, &a.Status, &a.ReviewComment, &a.ReviewedBy, &a.ReviewerName,
		&a.ReviewedAt, &a.AppliedAt, &imp, &a.IdempotencyKey, &a.CreatedAt, &a.UpdatedAt, &seed); err != nil {
		return nil, err
	}
	a.Template.ID = a.TemplateID
	a.IsImported = imp == 1
	if seed.Valid {
		v := seed.Int64
		a.SeedBatchID = &v
		a.IsTest = true
	}
	return &a, nil
}

func GetApplicationByID(ctx context.Context, q db.Querier, wsID, id int64) (*model.Application, error) {
	a, err := scanApp(q.QueryRowContext(ctx, appSelect+` WHERE a.workspace_id=? AND a.id=?`, wsID, id))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return a, err
}

func GetApplicationByIDGlobal(ctx context.Context, q db.Querier, id int64) (*model.Application, error) {
	a, err := scanApp(q.QueryRowContext(ctx, appSelect+` WHERE a.id=?`, id))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return a, err
}

func GetApplicationByIdem(ctx context.Context, q db.Querier, wsID int64, key string) (*model.Application, error) {
	if key == "" {
		return nil, nil
	}
	a, err := scanApp(q.QueryRowContext(ctx, appSelect+` WHERE a.workspace_id=? AND a.idempotency_key=?`, wsID, key))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return a, err
}

type AppFilter struct {
	WorkspaceID int64
	TemplateIDs []int64
	Statuses    []string
	ApplicantID *int64
	ApplicantKw string
	Keyword     string
	TitleExact  string
	From        string
	To          string
	IsImported  *bool
	Page        int
	PageSize    int
}

func buildAppWhere(f AppFilter) (string, []any) {
	var where []string
	var args []any
	if f.WorkspaceID > 0 {
		where = append(where, `a.workspace_id = ?`)
		args = append(args, f.WorkspaceID)
	}
	if len(f.TemplateIDs) > 0 {
		ph, a := inClauseInts(f.TemplateIDs)
		where = append(where, `a.template_id IN (`+ph+`)`)
		args = append(args, a...)
	}
	if len(f.Statuses) > 0 {
		ph, a := inClause(f.Statuses)
		where = append(where, `a.status IN (`+ph+`)`)
		args = append(args, a...)
	}
	if f.ApplicantID != nil {
		where = append(where, `a.applicant_id = ?`)
		args = append(args, *f.ApplicantID)
	}
	if f.ApplicantKw != "" {
		like := "%" + escapeLike(f.ApplicantKw) + "%"
		where = append(where, `(a.applicant_name LIKE ? ESCAPE '\' OR COALESCE(au.username,'') LIKE ? ESCAPE '\')`)
		args = append(args, like, like)
	}
	if f.Keyword != "" {
		like := "%" + escapeLike(f.Keyword) + "%"
		where = append(where, `(a.title LIKE ? ESCAPE '\' OR a.display_snapshot LIKE ? ESCAPE '\' OR a.applicant_name LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like)
	}
	if f.TitleExact != "" {
		where = append(where, `a.title = ?`)
		args = append(args, f.TitleExact)
	}
	if f.From != "" {
		where = append(where, `a.applied_at >= ?`)
		args = append(args, f.From)
	}
	if f.To != "" {
		where = append(where, `a.applied_at <= ?`)
		args = append(args, f.To)
	}
	if f.IsImported != nil {
		v := 0
		if *f.IsImported {
			v = 1
		}
		where = append(where, `a.is_imported = ?`)
		args = append(args, v)
	}
	if len(where) == 0 {
		return "", nil
	}
	return " WHERE " + strings.Join(where, " AND "), args
}

func ListApplications(ctx context.Context, q db.Querier, f AppFilter) ([]model.Application, int64, error) {
	cond, args := buildAppWhere(f)
	var total int64
	if err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM applications a LEFT JOIN users au ON au.id=a.applicant_id`+cond, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	p, ps := normPage(f.Page, f.PageSize)
	qargs := append(append([]any{}, args...), ps, (p-1)*ps)
	rows, err := q.QueryContext(ctx, appSelect+cond+` ORDER BY a.applied_at DESC, a.id DESC LIMIT ? OFFSET ?`, qargs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []model.Application{}
	for rows.Next() {
		a, err := scanApp(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, *a)
	}
	return items, total, rows.Err()
}

// IterateApplications streams rows without loading them all into memory (for export).
func IterateApplications(ctx context.Context, q db.Querier, f AppFilter, yield func(*model.Application) error) (int64, error) {
	cond, args := buildAppWhere(f)
	rows, err := q.QueryContext(ctx, appSelect+cond+` ORDER BY a.template_id ASC, a.number ASC, a.id ASC`, args...)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var n int64
	for rows.Next() {
		a, err := scanApp(rows)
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

func InsertApplication(ctx context.Context, q db.Querier, a *model.Application) (int64, error) {
	var keyArg any
	if a.IdempotencyKey != "" {
		keyArg = a.IdempotencyKey
	}
	res, err := q.ExecContext(ctx, `INSERT INTO applications
		(workspace_id, template_id, number, title, remark, void_reason, applicant_id, applicant_name, display_snapshot, blocks_snapshot,
		 status, review_comment, reviewed_by, reviewed_at, applied_at, is_imported, idempotency_key, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		a.WorkspaceID, a.TemplateID, a.Number, a.Title, a.Remark, a.ApplicantID, a.ApplicantName,
		a.Display, a.BlocksSnapshot, a.Status, a.ReviewComment, a.ReviewedBy, a.ReviewedAt, a.AppliedAt, boolInt(a.IsImported), keyArg, a.CreatedAt, a.UpdatedAt)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	a.ID = id
	return id, err
}

func UpdateApplicationContent(ctx context.Context, q db.Querier, a *model.Application) error {
	_, err := q.ExecContext(ctx, `UPDATE applications SET title=?, remark=?, applicant_id=?, applicant_name=?, updated_at=? WHERE id=? AND workspace_id=?`,
		a.Title, a.Remark, a.ApplicantID, a.ApplicantName, a.UpdatedAt, a.ID, a.WorkspaceID)
	return err
}

func TransitionPendingStatus(ctx context.Context, q db.Querier, appID, wsID int64, newStatus, comment string, reviewerID *int64, reviewedAt, now string) (bool, error) {
	res, err := q.ExecContext(ctx, `UPDATE applications SET status=?, review_comment=?, reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=? AND workspace_id=? AND status='pending'`,
		newStatus, comment, reviewerID, reviewedAt, now, appID, wsID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func CancelApplicationStatus(ctx context.Context, q db.Querier, appID, wsID int64, now string) (bool, error) {
	res, err := q.ExecContext(ctx, `UPDATE applications SET status='cancelled', updated_at=? WHERE id=? AND workspace_id=? AND status='pending'`, now, appID, wsID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func VoidApprovedStatus(ctx context.Context, q db.Querier, appID, wsID int64, reason, now string) (bool, error) {
	res, err := q.ExecContext(ctx, `UPDATE applications SET status='voided', void_reason=?, updated_at=? WHERE id=? AND workspace_id=? AND status='approved'`, reason, now, appID, wsID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func CountPendingByTemplate(ctx context.Context, q db.Querier, wsID, tplID int64) (int64, error) {
	var n int64
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM applications WHERE workspace_id=? AND template_id=? AND status='pending'`, wsID, tplID).Scan(&n)
	return n, err
}

func CountApplicationsByIDsOutside(ctx context.Context, q db.Querier, tplIDs []int64, keepAppIDs []int64) (int64, error) {
	if len(tplIDs) == 0 {
		return 0, nil
	}
	ph, args := inClauseInts(tplIDs)
	cond := `template_id IN (` + ph + `)`
	if len(keepAppIDs) > 0 {
		ph2, args2 := inClauseInts(keepAppIDs)
		cond += ` AND id NOT IN (` + ph2 + `)`
		args = append(args, args2...)
	}
	var n int64
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM applications WHERE `+cond, args...).Scan(&n)
	return n, err
}

func CountApplicationsByApplicantOutside(ctx context.Context, q db.Querier, userIDs []int64, keepAppIDs []int64) (int64, error) {
	if len(userIDs) == 0 {
		return 0, nil
	}
	ph, args := inClauseInts(userIDs)
	cond := `applicant_id IN (` + ph + `)`
	if len(keepAppIDs) > 0 {
		ph2, args2 := inClauseInts(keepAppIDs)
		cond += ` AND id NOT IN (` + ph2 + `)`
		args = append(args, args2...)
	}
	var n int64
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM applications WHERE `+cond, args...).Scan(&n)
	return n, err
}
