package repo

import (
	"context"
	"database/sql"

	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
)

func GetNextNumber(ctx context.Context, q db.Querier, wsID, tplID int64) (int64, error) {
	var n int64
	err := q.QueryRowContext(ctx, `SELECT next_number FROM number_sequences WHERE workspace_id=? AND template_id=?`, wsID, tplID).Scan(&n)
	if err == sql.ErrNoRows {
		return 1, nil
	}
	return n, err
}

func EnsureSequence(ctx context.Context, q db.Querier, wsID, tplID int64) error {
	_, err := q.ExecContext(ctx, `INSERT INTO number_sequences (workspace_id, template_id, next_number) VALUES (?, ?, 1)
		ON CONFLICT(workspace_id, template_id) DO NOTHING`, wsID, tplID)
	return err
}

// NextNewNumber increments the cursor and returns the newly issued number (N -> N+1, returns N).
func NextNewNumber(ctx context.Context, q db.Querier, wsID, tplID int64) (int64, error) {
	if err := EnsureSequence(ctx, q, wsID, tplID); err != nil {
		return 0, err
	}
	var n int64
	err := q.QueryRowContext(ctx, `UPDATE number_sequences SET next_number = next_number + 1 WHERE workspace_id=? AND template_id=? RETURNING next_number - 1`, wsID, tplID).Scan(&n)
	return n, err
}

func UpdateSequenceCursor(ctx context.Context, q db.Querier, wsID, tplID, next int64) error {
	if err := EnsureSequence(ctx, q, wsID, tplID); err != nil {
		return err
	}
	_, err := q.ExecContext(ctx, `UPDATE number_sequences SET next_number=? WHERE workspace_id=? AND template_id=?`, next, wsID, tplID)
	return err
}

func FindMinAvailableNumber(ctx context.Context, q db.Querier, wsID, tplID int64) (id int64, number int64, err error) {
	err = q.QueryRowContext(ctx, `SELECT id, number FROM document_numbers
		WHERE workspace_id=? AND template_id=? AND status='available'
		ORDER BY number ASC LIMIT 1`, wsID, tplID).Scan(&id, &number)
	return id, number, err
}

func ReserveAvailableNumber(ctx context.Context, q db.Querier, numRowID, userID int64, now string) (bool, error) {
	res, err := q.ExecContext(ctx, `UPDATE document_numbers
		SET status='reserved', reserved_by=?, reserved_at=?, allocated_at=NULL
		WHERE id=? AND status='available'`, userID, now, numRowID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func InsertReservedNumber(ctx context.Context, q db.Querier, wsID, tplID, number, userID int64, now string) (int64, error) {
	res, err := q.ExecContext(ctx, `INSERT INTO document_numbers
		(workspace_id, template_id, number, status, reserved_by, reserved_at, created_at)
		VALUES (?, ?, ?, 'reserved', ?, ?, ?)`, wsID, tplID, number, userID, now, now)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func LinkNumberApplication(ctx context.Context, q db.Querier, numRowID, appID int64) error {
	_, err := q.ExecContext(ctx, `UPDATE document_numbers SET application_id=? WHERE id=?`, appID, numRowID)
	return err
}

func MarkNumberAllocated(ctx context.Context, q db.Querier, wsID, tplID, number int64, now string) (bool, error) {
	res, err := q.ExecContext(ctx, `UPDATE document_numbers
		SET status='allocated', allocated_at=?
		WHERE workspace_id=? AND template_id=? AND number=? AND status='reserved'`, now, wsID, tplID, number)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func ReleaseNumber(ctx context.Context, q db.Querier, wsID, tplID, number int64, fromStatus string) (bool, error) {
	res, err := q.ExecContext(ctx, `UPDATE document_numbers
		SET status='available', application_id=NULL, allocated_at=NULL
		WHERE workspace_id=? AND template_id=? AND number=? AND status=?`, wsID, tplID, number, fromStatus)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

type ExistingNumber struct {
	ID            int64
	Status        string
	ApplicationID *int64
}

func ExistingNumbers(ctx context.Context, q db.Querier, wsID, tplID int64, numbers []int64) (map[int64]ExistingNumber, error) {
	out := map[int64]ExistingNumber{}
	for start := 0; start < len(numbers); start += 400 {
		end := start + 400
		if end > len(numbers) {
			end = len(numbers)
		}
		ph, args := inClauseInts(numbers[start:end])
		rows, err := q.QueryContext(ctx, `SELECT id, number, status, application_id FROM document_numbers
			WHERE workspace_id=? AND template_id=? AND number IN (`+ph+`)`,
			append([]any{wsID, tplID}, args...)...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, num int64
			var e ExistingNumber
			if err := rows.Scan(&id, &num, &e.Status, &e.ApplicationID); err != nil {
				_ = rows.Close()
				return nil, err
			}
			e.ID = id
			out[num] = e
		}
		_ = rows.Close()
	}
	return out, nil
}

func PoolStats(ctx context.Context, q db.Querier, t *model.Template) (*model.PoolStat, error) {
	next, err := GetNextNumber(ctx, q, t.WorkspaceID, t.ID)
	if err != nil {
		return nil, err
	}
	st := &model.PoolStat{
		TemplateID: t.ID, TemplateName: t.Name, WorkspaceID: t.WorkspaceID,
		NextNumber: next, MaxNumber: t.MaxNumber, Status: t.Status, AvailableNumbers: []int64{},
	}
	rows, err := q.QueryContext(ctx, `SELECT status, COUNT(*) FROM document_numbers
		WHERE workspace_id=? AND template_id=? GROUP BY status`, t.WorkspaceID, t.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var status string
		var c int64
		if err := rows.Scan(&status, &c); err != nil {
			_ = rows.Close()
			return nil, err
		}
		switch status {
		case model.NumberAllocated:
			st.AllocatedCount = c
		case model.NumberReserved:
			st.ReservedCount = c
		case model.NumberAvailable:
			st.AvailableCount = c
		}
	}
	_ = rows.Close()
	if err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM document_numbers
		WHERE workspace_id=? AND template_id=? AND status='allocated' AND application_id IS NULL`, t.WorkspaceID, t.ID).Scan(&st.PlaceholderCount); err != nil {
		return nil, err
	}

	arows, err := q.QueryContext(ctx, `SELECT number FROM document_numbers
		WHERE workspace_id=? AND template_id=? AND status='available'
		ORDER BY number ASC LIMIT 20`, t.WorkspaceID, t.ID)
	if err != nil {
		return nil, err
	}
	defer arows.Close()
	for arows.Next() {
		var n int64
		if err := arows.Scan(&n); err != nil {
			return nil, err
		}
		st.AvailableNumbers = append(st.AvailableNumbers, n)
	}
	return st, nil
}

// Number reservation holder lookup for import preview messages.
func PendingHolderByNumber(ctx context.Context, q db.Querier, wsID, tplID, number int64) (string, string, int64) {
	var name, title string
	var id int64
	err := q.QueryRowContext(ctx, `SELECT id, applicant_name, title FROM applications
		WHERE workspace_id=? AND template_id=? AND number=? AND status='pending'
		ORDER BY id DESC LIMIT 1`, wsID, tplID, number).Scan(&id, &name, &title)
	if err != nil {
		return "", "", 0
	}
	return name, title, id
}

// MaxPoolNumber returns the largest existing number in the pool (0 if pool empty).
func MaxPoolNumber(ctx context.Context, q db.Querier, wsID, tplID int64) (int64, error) {
	var m sql.NullInt64
	if err := q.QueryRowContext(ctx, `SELECT MAX(number) FROM document_numbers WHERE workspace_id=? AND template_id=?`, wsID, tplID).Scan(&m); err != nil {
		return 0, err
	}
	if !m.Valid {
		return 0, nil
	}
	return m.Int64, nil
}

// ExistingPoolNumbersUpTo returns all numbers <= limit already present in document_numbers.
func ExistingPoolNumbersUpTo(ctx context.Context, q db.Querier, wsID, tplID, limit int64) (map[int64]bool, error) {
	out := map[int64]bool{}
	if limit < 1 {
		return out, nil
	}
	rows, err := q.QueryContext(ctx, `SELECT number FROM document_numbers WHERE workspace_id=? AND template_id=? AND number <= ?`, wsID, tplID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var n int64
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		out[n] = true
	}
	return out, rows.Err()
}

// InsertPlaceholderNumber reserves a gap slot (< next_number) as allocated-without-application
// so I3 (1..N-1 all present) holds without fabricating application ledger rows.
// Online allocation never issues it (online takes only 'available' or new cursor numbers).
func InsertPlaceholderNumber(ctx context.Context, q db.Querier, wsID, tplID, number int64, createdAt string) (int64, error) {
	res, err := q.ExecContext(ctx, `INSERT INTO document_numbers
		(workspace_id, template_id, number, status, application_id, created_at)
		VALUES (?, ?, ?, 'allocated', NULL, ?)`, wsID, tplID, number, createdAt)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// ClaimPlaceholderNumber converts a placeholder slot into a real allocated imported number row.
func ClaimPlaceholderNumber(ctx context.Context, q db.Querier, rowID int64, reservedBy *int64, reservedAt, allocatedAt string) error {
	_, err := q.ExecContext(ctx, `UPDATE document_numbers
		SET reserved_by=?, reserved_at=?, allocated_at=? WHERE id=? AND status='allocated' AND application_id IS NULL`,
		reservedBy, reservedAt, allocatedAt, rowID)
	return err
}
