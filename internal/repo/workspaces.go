package repo

import (
	"context"
	"database/sql"

	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

const wsCols = `id, name, description, status, created_at, updated_at, seed_batch_id`

func scanWorkspace(sc interface{ Scan(...any) error }) (*model.Workspace, error) {
	var w model.Workspace
	var seed sql.NullInt64
	if err := sc.Scan(&w.ID, &w.Name, &w.Description, &w.Status, &w.CreatedAt, &w.UpdatedAt, &seed); err != nil {
		return nil, err
	}
	if seed.Valid {
		v := seed.Int64
		w.SeedBatchID = &v
		w.IsTest = true
	}
	return &w, nil
}

func GetWorkspaceByID(ctx context.Context, q db.Querier, id int64) (*model.Workspace, error) {
	w, err := scanWorkspace(q.QueryRowContext(ctx, `SELECT `+wsCols+` FROM workspaces WHERE id=?`, id))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return w, err
}

func GetWorkspaceByName(ctx context.Context, q db.Querier, name string) (*model.Workspace, error) {
	w, err := scanWorkspace(q.QueryRowContext(ctx, `SELECT `+wsCols+` FROM workspaces WHERE name=?`, name))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return w, err
}

func ListWorkspaces(ctx context.Context, q db.Querier, userID int64, isSuperAdmin bool) ([]model.Workspace, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT w.id, w.name, w.description, w.status, w.created_at, w.updated_at, w.seed_batch_id, COALESCE(m.role, '')
		FROM workspaces w
		LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ?
		ORDER BY w.status ASC, w.name ASC, w.id ASC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var all []model.Workspace
	for rows.Next() {
		var w model.Workspace
		var mr string
		var seed sql.NullInt64
		if err := rows.Scan(&w.ID, &w.Name, &w.Description, &w.Status, &w.CreatedAt, &w.UpdatedAt, &seed, &mr); err != nil {
			return nil, err
		}
		if seed.Valid {
			v := seed.Int64
			w.SeedBatchID = &v
			w.IsTest = true
		}
		if isSuperAdmin {
			w.MyRole = model.RoleSuperAdmin
			w.IsAdmin = true
			all = append(all, w)
			continue
		}
		if mr == "" {
			continue // non-members never see the workspace in their list
		}
		w.MyRole = mr
		w.IsAdmin = mr == model.RoleWorkspaceAdmin
		all = append(all, w)
	}
	return all, rows.Err()
}

func ListAllWorkspaceNames(ctx context.Context, q db.Querier) (map[string]model.Workspace, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+wsCols+` FROM workspaces`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]model.Workspace{}
	for rows.Next() {
		w, err := scanWorkspace(rows)
		if err != nil {
			return nil, err
		}
		out[w.Name] = *w
	}
	return out, rows.Err()
}

func InsertWorkspace(ctx context.Context, q db.Querier, w *model.Workspace) (int64, error) {
	res, err := q.ExecContext(ctx, `INSERT INTO workspaces (name, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
		w.Name, w.Description, w.Status, w.CreatedAt, w.UpdatedAt)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	w.ID = id
	return id, err
}

func UpdateWorkspace(ctx context.Context, q db.Querier, w *model.Workspace) error {
	_, err := q.ExecContext(ctx, `UPDATE workspaces SET name=?, description=?, status=?, updated_at=? WHERE id=?`,
		w.Name, w.Description, w.Status, w.UpdatedAt, w.ID)
	return err
}

func GetMemberRole(ctx context.Context, q db.Querier, wsID, userID int64) (string, error) {
	var role string
	err := q.QueryRowContext(ctx, `SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=?`, wsID, userID).Scan(&role)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return role, err
}

func ListMembers(ctx context.Context, q db.Querier, wsID int64) ([]model.Member, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT m.workspace_id, m.user_id, u.username, u.display_name, m.role, u.is_active, m.created_at
		FROM workspace_members m JOIN users u ON u.id = m.user_id
		WHERE m.workspace_id = ?
		ORDER BY CASE m.role WHEN 'workspace_admin' THEN 0 ELSE 1 END, u.username ASC`, wsID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []model.Member{}
	for rows.Next() {
		var m model.Member
		var act int
		if err := rows.Scan(&m.WorkspaceID, &m.UserID, &m.Username, &m.DisplayName, &m.Role, &act, &m.CreatedAt); err != nil {
			return nil, err
		}
		m.IsActive = act == 1
		items = append(items, m)
	}
	return items, rows.Err()
}

func InsertMember(ctx context.Context, q db.Querier, wsID, userID int64, role, now string) error {
	_, err := q.ExecContext(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`, wsID, userID, role, now)
	return err
}

func UpdateMemberRole(ctx context.Context, q db.Querier, wsID, userID int64, role string) (bool, error) {
	res, err := q.ExecContext(ctx, `UPDATE workspace_members SET role=? WHERE workspace_id=? AND user_id=?`, role, wsID, userID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func DeleteMember(ctx context.Context, q db.Querier, wsID, userID int64) (bool, error) {
	res, err := q.ExecContext(ctx, `DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?`, wsID, userID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// WorkspaceHasNonSeedMembers checks whether memberships outside allowed user IDs exist.
func WorkspaceHasNonSeedMembers(ctx context.Context, q db.Querier, wsID int64, allowedUserIDs []int64) (bool, error) {
	rows, err := q.QueryContext(ctx, `SELECT user_id FROM workspace_members WHERE workspace_id=?`, wsID)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	allowed := map[int64]bool{}
	for _, id := range allowedUserIDs {
		allowed[id] = true
	}
	for rows.Next() {
		var uid int64
		if err := rows.Scan(&uid); err != nil {
			return false, err
		}
		if !allowed[uid] {
			return true, nil
		}
	}
	return false, rows.Err()
}
