package repo

import (
	"context"
	"database/sql"
	"strings"

	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

const userCols = `id, username, password_hash, display_name, is_super_admin, is_active, token_version, created_at, updated_at, seed_batch_id`

func scanUser(sc interface{ Scan(...any) error }) (*model.User, error) {
	var u model.User
	var sa, act int
	var seed sql.NullInt64
	if err := sc.Scan(&u.ID, &u.Username, &u.PasswordHash, &u.DisplayName, &sa, &act, &u.TokenVersion, &u.CreatedAt, &u.UpdatedAt, &seed); err != nil {
		return nil, err
	}
	u.IsSuperAdmin = sa == 1
	u.IsActive = act == 1
	if seed.Valid {
		v := seed.Int64
		u.SeedBatchID = &v
		u.IsTest = true
	}
	return &u, nil
}

func GetUserByID(ctx context.Context, q db.Querier, id int64) (*model.User, error) {
	row := q.QueryRowContext(ctx, `SELECT `+userCols+` FROM users WHERE id = ?`, id)
	u, err := scanUser(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return u, err
}

func GetUserByUsername(ctx context.Context, q db.Querier, username string) (*model.User, error) {
	row := q.QueryRowContext(ctx, `SELECT `+userCols+` FROM users WHERE username = ?`, model.NormalizeUsername(username))
	u, err := scanUser(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return u, err
}

type UserFilter struct {
	Keyword      string
	Status       string // active | disabled | all
	IsSuperAdmin *bool
	Page         int
	PageSize     int
}

// ListUserWorkspaceRoles 批量取回一批账号在各工作区中的角色（供用户管理列表展示真实角色权限）。
func ListUserWorkspaceRoles(ctx context.Context, q db.Querier, userIDs []int64) (map[int64][]model.UserWorkspaceRole, error) {
	out := map[int64][]model.UserWorkspaceRole{}
	if len(userIDs) == 0 {
		return out, nil
	}
	ph := strings.TrimRight(strings.Repeat("?,", len(userIDs)), ",")
	args := make([]any, 0, len(userIDs))
	for _, id := range userIDs {
		args = append(args, id)
	}
	rows, err := q.QueryContext(ctx, `SELECT m.user_id, m.workspace_id, w.name, m.role
		FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
		WHERE m.user_id IN (`+ph+`)
		ORDER BY w.name ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var uid, wid int64
		var name, role string
		if err := rows.Scan(&uid, &wid, &name, &role); err != nil {
			return nil, err
		}
		out[uid] = append(out[uid], model.UserWorkspaceRole{WorkspaceID: wid, WorkspaceName: name, Role: role})
	}
	return out, rows.Err()
}

func ListUsers(ctx context.Context, q db.Querier, f UserFilter) ([]model.User, int64, error) {
	var where []string
	var args []any
	if f.Keyword != "" {
		like := "%" + escapeLike(f.Keyword) + "%"
		where = append(where, `(username LIKE ? ESCAPE '\' OR display_name LIKE ? ESCAPE '\')`)
		args = append(args, like, like)
	}
	if f.Status == "active" {
		where = append(where, `is_active = 1`)
	} else if f.Status == "disabled" {
		where = append(where, `is_active = 0`)
	}
	if f.IsSuperAdmin != nil {
		if *f.IsSuperAdmin {
			where = append(where, `is_super_admin = 1`)
		} else {
			where = append(where, `is_super_admin = 0`)
		}
	}
	cond := ""
	if len(where) > 0 {
		cond = " WHERE " + strings.Join(where, " AND ")
	}
	var total int64
	if err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`+cond, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	p, ps := normPage(f.Page, f.PageSize)
	args = append(args, ps, (p-1)*ps)
	rows, err := q.QueryContext(ctx, `SELECT `+userCols+` FROM users`+cond+` ORDER BY id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []model.User{}
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, *u)
	}
	return items, total, rows.Err()
}

func UsersByUsernames(ctx context.Context, q db.Querier, usernames []string) (map[string]model.User, error) {
	out := map[string]model.User{}
	for start := 0; start < len(usernames); start += 400 {
		end := start + 400
		if end > len(usernames) {
			end = len(usernames)
		}
		chunk := usernames[start:end]
		ph, args := inClause(chunk)
		rows, err := q.QueryContext(ctx, `SELECT `+userCols+` FROM users WHERE username IN (`+ph+`)`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			u, err := scanUser(rows)
			if err != nil {
				_ = rows.Close()
				return nil, err
			}
			out[u.Username] = *u
		}
		_ = rows.Close()
	}
	return out, nil
}

func InsertUser(ctx context.Context, q db.Querier, u *model.User) (int64, error) {
	sa, act := boolInt(u.IsSuperAdmin), boolInt(u.IsActive)
	res, err := q.ExecContext(ctx, `INSERT INTO users (username, password_hash, display_name, is_super_admin, is_active, token_version, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		u.Username, u.PasswordHash, u.DisplayName, sa, act, u.TokenVersion, u.CreatedAt, u.UpdatedAt)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err == nil {
		u.ID = id
	}
	return id, err
}

func UpdateUser(ctx context.Context, q db.Querier, u *model.User) error {
	_, err := q.ExecContext(ctx, `UPDATE users SET password_hash=?, display_name=?, is_super_admin=?, is_active=?, token_version=?, updated_at=? WHERE id=?`,
		u.PasswordHash, u.DisplayName, boolInt(u.IsSuperAdmin), boolInt(u.IsActive), u.TokenVersion, u.UpdatedAt, u.ID)
	return err
}

// DeleteMembersByUsers 删除指定账号在所有工作区的成员关系（删除用户前必须先解除外键约束）。
func DeleteMembersByUsers(ctx context.Context, q db.Querier, userIDs []int64) (int64, error) {
	if len(userIDs) == 0 {
		return 0, nil
	}
	ph, args := inClauseInts(userIDs)
	res, err := q.ExecContext(ctx, `DELETE FROM workspace_members WHERE user_id IN (`+ph+`)`, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// DeleteUser 永久删除一个账号（调用方须已确认该账号已停用）。
func DeleteUser(ctx context.Context, q db.Querier, id int64) (int64, error) {
	res, err := q.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func CountActiveSuperAdminsExcluding(ctx context.Context, q db.Querier, excludeID int64) (int64, error) {
	var n int64
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE is_super_admin=1 AND is_active=1 AND id != ?`, excludeID).Scan(&n)
	return n, err
}

func CountUsers(ctx context.Context, q db.Querier) (int64, error) {
	var n int64
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&n)
	return n, err
}

func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}

func inClause(vals []string) (string, []any) {
	ph := make([]string, len(vals))
	args := make([]any, len(vals))
	for i, v := range vals {
		ph[i] = "?"
		args[i] = v
	}
	return strings.Join(ph, ","), args
}

func inClauseInts(vals []int64) (string, []any) {
	ph := make([]string, len(vals))
	args := make([]any, len(vals))
	for i, v := range vals {
		ph[i] = "?"
		args[i] = v
	}
	return strings.Join(ph, ","), args
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func normPage(p, ps int) (int, int) {
	if p < 1 {
		p = 1
	}
	if ps < 1 {
		ps = 20
	}
	if ps > 100 {
		ps = 100
	}
	return p, ps
}
