package repo

import (
	"context"
	"database/sql"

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

func DeleteSeedBatchByID(ctx context.Context, q db.Querier, id int64) error {
	_, err := q.ExecContext(ctx, `DELETE FROM seed_batches WHERE id=?`, id)
	return err
}
