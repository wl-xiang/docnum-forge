package repo

import (
	"context"
	"database/sql"
	"strings"

	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

func CountSeedBatches(ctx context.Context, q db.Querier) (int64, error) {
	var n int64
	err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM seed_batches`).Scan(&n)
	return n, err
}

func LatestSeedBatch(ctx context.Context, q db.Querier) (*model.SeedBatch, error) {
	row := q.QueryRowContext(ctx, `SELECT id, created_by, config, workspace_ids, user_ids, template_ids, application_ids, created_at FROM seed_batches ORDER BY id DESC LIMIT 1`)
	var b model.SeedBatch
	if err := row.Scan(&b.ID, &b.CreatedBy, &b.Config, &b.WorkspaceIDs, &b.UserIDs, &b.TemplateIDs, &b.ApplicationIDs, &b.CreatedAt); err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &b, nil
}

func GetSeedBatchByID(ctx context.Context, q db.Querier, id int64) (*model.SeedBatch, error) {
	row := q.QueryRowContext(ctx, `SELECT id, created_by, config, workspace_ids, user_ids, template_ids, application_ids, created_at FROM seed_batches WHERE id=?`, id)
	var b model.SeedBatch
	if err := row.Scan(&b.ID, &b.CreatedBy, &b.Config, &b.WorkspaceIDs, &b.UserIDs, &b.TemplateIDs, &b.ApplicationIDs, &b.CreatedAt); err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &b, nil
}

func InsertSeedBatch(ctx context.Context, q db.Querier, b *model.SeedBatch) (int64, error) {
	res, err := q.ExecContext(ctx, `INSERT INTO seed_batches (created_by, config, workspace_ids, user_ids, template_ids, application_ids, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, b.CreatedBy, b.Config, b.WorkspaceIDs, b.UserIDs, b.TemplateIDs, b.ApplicationIDs, b.CreatedAt)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	b.ID = id
	return id, err
}

// UpdateSeedBatch 补写批次实际创建的实体 ID 列表。
func UpdateSeedBatch(ctx context.Context, q db.Querier, b *model.SeedBatch) error {
	_, err := q.ExecContext(ctx, `UPDATE seed_batches SET config=?, workspace_ids=?, user_ids=?, template_ids=?, application_ids=? WHERE id=?`,
		b.Config, b.WorkspaceIDs, b.UserIDs, b.TemplateIDs, b.ApplicationIDs, b.ID)
	return err
}

// MarkSeedEntities 给本次生成的实体打上测试数据标记（seed_batch_id），
// 前端据此在列表中展示「测试」标记，值与 seed_batches.id 对应。
func MarkSeedEntities(ctx context.Context, q db.Querier, batchID int64, wsIDs, userIDs, tplIDs, appIDs []int64) error {
	mark := func(table string, ids []int64) error {
		if len(ids) == 0 {
			return nil
		}
		ph := strings.TrimRight(strings.Repeat("?,", len(ids)), ",")
		args := make([]any, 0, len(ids)+1)
		args = append(args, batchID)
		for _, id := range ids {
			args = append(args, id)
		}
		_, err := q.ExecContext(ctx, `UPDATE `+table+` SET seed_batch_id=? WHERE id IN (`+ph+`)`, args...)
		return err
	}
	if err := mark("workspaces", wsIDs); err != nil {
		return err
	}
	if err := mark("users", userIDs); err != nil {
		return err
	}
	if err := mark("number_templates", tplIDs); err != nil {
		return err
	}
	return mark("applications", appIDs)
}

func DeleteSeedBatchByID(ctx context.Context, q db.Querier, id int64) error {
	_, err := q.ExecContext(ctx, `DELETE FROM seed_batches WHERE id=?`, id)
	return err
}
