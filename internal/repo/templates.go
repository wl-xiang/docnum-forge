package repo

import (
	"context"
	"database/sql"

	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

const tplCols = `id, workspace_id, name, blocks_json, sample, pad_width, max_number, status, created_by, created_at, updated_at, seed_batch_id`

func scanTemplate(sc interface{ Scan(...any) error }) (*model.Template, error) {
	var t model.Template
	var seed sql.NullInt64
	if err := sc.Scan(&t.ID, &t.WorkspaceID, &t.Name, &t.BlocksJSON, &t.Sample, &t.PadWidth, &t.MaxNumber, &t.Status, &t.CreatedBy, &t.CreatedAt, &t.UpdatedAt, &seed); err != nil {
		return nil, err
	}
	if seed.Valid {
		v := seed.Int64
		t.SeedBatchID = &v
		t.IsTest = true
	}
	blocks, err := model.DecodeBlocks(t.BlocksJSON)
	if err != nil {
		return nil, err
	}
	t.Blocks = blocks
	return &t, nil
}

func GetTemplateByID(ctx context.Context, q db.Querier, wsID, id int64) (*model.Template, error) {
	t, err := scanTemplate(q.QueryRowContext(ctx, `SELECT `+tplCols+` FROM number_templates WHERE workspace_id=? AND id=?`, wsID, id))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return t, err
}

func GetTemplateByName(ctx context.Context, q db.Querier, wsID int64, name string) (*model.Template, error) {
	t, err := scanTemplate(q.QueryRowContext(ctx, `SELECT `+tplCols+` FROM number_templates WHERE workspace_id=? AND name=?`, wsID, name))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return t, err
}

func ListTemplates(ctx context.Context, q db.Querier, wsID int64, status string) ([]model.Template, error) {
	cond := `WHERE workspace_id = ?`
	if status == "active" || status == "archived" {
		cond += ` AND status = ?`
	}
	var rows *sql.Rows
	var err error
	if cond == `WHERE workspace_id = ?` {
		rows, err = q.QueryContext(ctx, `SELECT `+tplCols+` FROM number_templates WHERE workspace_id=? ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, id DESC`, wsID)
	} else {
		rows, err = q.QueryContext(ctx, `SELECT `+tplCols+` FROM number_templates `+cond+` ORDER BY id DESC`, wsID, status)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []model.Template{}
	for rows.Next() {
		t, err := scanTemplate(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, *t)
	}
	return items, rows.Err()
}

func InsertTemplate(ctx context.Context, q db.Querier, t *model.Template) (int64, error) {
	res, err := q.ExecContext(ctx, `INSERT INTO number_templates
		(workspace_id, name, blocks_json, sample, pad_width, max_number, status, created_by, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		t.WorkspaceID, t.Name, t.BlocksJSON, t.Sample, t.PadWidth, t.MaxNumber, t.Status, t.CreatedBy, t.CreatedAt, t.UpdatedAt)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	t.ID = id
	return id, err
}

func UpdateTemplate(ctx context.Context, q db.Querier, t *model.Template) error {
	_, err := q.ExecContext(ctx, `UPDATE number_templates SET name=?, blocks_json=?, sample=?, pad_width=?, max_number=?, updated_at=? WHERE id=? AND workspace_id=?`,
		t.Name, t.BlocksJSON, t.Sample, t.PadWidth, t.MaxNumber, t.UpdatedAt, t.ID, t.WorkspaceID)
	return err
}

func SetTemplateStatus(ctx context.Context, q db.Querier, wsID, id int64, status, now string) error {
	_, err := q.ExecContext(ctx, `UPDATE number_templates SET status=?, updated_at=? WHERE id=? AND workspace_id=?`, status, now, id, wsID)
	return err
}

// ListTemplateNamesExisting returns all names for a workspace to pick collision-free clone names.
func ListTemplateNames(ctx context.Context, q db.Querier, wsID int64) (map[string]bool, error) {
	rows, err := q.QueryContext(ctx, `SELECT name FROM number_templates WHERE workspace_id=?`, wsID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		out[n] = true
	}
	return out, rows.Err()
}

func ListAllTemplateIDsInWorkspaces(ctx context.Context, q db.Querier, wsIDs []int64) ([]int64, error) {
	if len(wsIDs) == 0 {
		return nil, nil
	}
	ph, args := inClauseInts(wsIDs)
	rows, err := q.QueryContext(ctx, `SELECT id FROM number_templates WHERE workspace_id IN (`+ph+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
