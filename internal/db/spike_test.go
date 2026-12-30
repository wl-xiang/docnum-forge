package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestSpikeSQLiteDriverSemantics(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "spike.db")
	d, err := OpenAt(path, 200)
	if err != nil {
		t.Fatalf("OpenAt: %v", err)
	}
	defer d.Close()
	ctx := context.Background()

	var version string
	if err := d.Write.QueryRowContext(ctx, `SELECT sqlite_version()`).Scan(&version); err != nil {
		t.Fatal(err)
	}
	var major, minor, patch int
	if _, err := fmt.Sscanf(version, "%d.%d.%d", &major, &minor, &patch); err != nil {
		t.Fatal(err)
	}
	if major < 3 || (major == 3 && minor < 35) {
		t.Fatalf("SQLite version %s too old for RETURNING", version)
	}
	t.Logf("SQLite version: %s", version)

	// Verify WAL and foreign_keys on multiple read connections and write connection.
	conns := []*sql.Conn{}
	for i := 0; i < 4; i++ {
		c, err := d.Read.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		conns = append(conns, c)
		defer c.Close()
		var fk int
		var jm string
		if err := c.QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&fk); err != nil {
			t.Fatal(err)
		}
		if err := c.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&jm); err != nil {
			t.Fatal(err)
		}
		if fk != 1 || jm != "wal" {
			t.Fatalf("conn %d foreign_keys=%d journal_mode=%s", i, fk, jm)
		}
	}
	var wfk int
	var wsyn string
	if err := d.Write.QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&wfk); err != nil {
		t.Fatal(err)
	}
	if err := d.Write.QueryRowContext(ctx, `PRAGMA synchronous`).Scan(&wsyn); err != nil {
		t.Fatal(err)
	}
	// synchronous FULL = 2
	if wfk != 1 || wsyn != "2" {
		t.Fatalf("write foreign_keys=%d synchronous=%s", wfk, wsyn)
	}

	// Verify _txlock=immediate: with short busy_timeout, a second BeginTx must fail with busy
	// while the first transaction is open (even if the first only did a read or is idle).
	shortCfgPath := filepath.Join(dir, "short.db")
	shortD, err := OpenAt(shortCfgPath, 120)
	if err != nil {
		t.Fatal(err)
	}
	defer shortD.Close()
	tx1, err := shortD.Write.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx1.Rollback()
	// Hold tx1 open. With BEGIN IMMEDIATE, a separate write-capable BEGIN IMMEDIATE cannot start.
	// Use a separate handle so we do not queue behind SetMaxOpenConns(1) (which also proves pool limit).
	rawImm, err := sql.Open("sqlite", "file:"+filepath.ToSlash(shortCfgPath)+"?_txlock=immediate&_pragma=busy_timeout(120)")
	if err != nil {
		t.Fatal(err)
	}
	defer rawImm.Close()
	rawImm.SetMaxOpenConns(1)
	start := time.Now()
	ctxT, cancel := context.WithTimeout(ctx, 1*time.Second)
	defer cancel()
	txBlocked, errImm := rawImm.BeginTx(ctxT, nil)
	elapsed := time.Since(start)
	if txBlocked != nil {
		_ = txBlocked.Rollback()
	}
	if errImm == nil {
		t.Fatalf("_txlock=immediate did not acquire write lock at BeginTx (second BeginTx succeeded)")
	}
	if !errors.Is(errImm, context.DeadlineExceeded) && elapsed < 80*time.Millisecond {
		t.Fatalf("expected busy wait ~120ms before failing, err=%v elapsed=%v", errImm, elapsed)
	}
	t.Logf("BEGIN IMMEDIATE lock acquisition confirmed: second BeginTx blocked and failed with %v after %v", errImm, elapsed)
	_ = tx1.Rollback()

	// RETURNING works inside transaction.
	_, err = shortD.Write.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS seq_test (id INTEGER PRIMARY KEY, n INTEGER NOT NULL)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = shortD.Write.ExecContext(ctx, `INSERT INTO seq_test (id, n) VALUES (1, 1)`)
	if err != nil {
		t.Fatal(err)
	}
	if err := shortD.WithTx(ctx, func(tctx context.Context) error {
		var got int
		if err := Q(tctx, shortD.Write).QueryRowContext(tctx, `UPDATE seq_test SET n = n + 1 WHERE id = 1 RETURNING n - 1`).Scan(&got); err != nil {
			return err
		}
		if got != 1 {
			return fmt.Errorf("expected returned 1, got %d", got)
		}
		return nil
	}); err != nil {
		t.Fatalf("RETURNING in tx failed: %v", err)
	}

	// 30 concurrent write transactions on single-writer pool all succeed with contiguous sequence numbers.
	_, err = shortD.Write.ExecContext(ctx, `CREATE TABLE counter (id INTEGER PRIMARY KEY, next_n INTEGER NOT NULL)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = shortD.Write.ExecContext(ctx, `INSERT INTO counter (id, next_n) VALUES (1, 1)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = shortD.Write.ExecContext(ctx, `CREATE TABLE taken (n INTEGER NOT NULL UNIQUE)`)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var errs int32
	startCh := make(chan struct{})
	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-startCh
			err := shortD.WithTx(context.Background(), func(tctx context.Context) error {
				var n int
				if err := Q(tctx, shortD.Write).QueryRowContext(tctx, `UPDATE counter SET next_n = next_n + 1 WHERE id = 1 RETURNING next_n - 1`).Scan(&n); err != nil {
					return err
				}
				_, err := Q(tctx, shortD.Write).ExecContext(tctx, `INSERT INTO taken (n) VALUES (?)`, n)
				return err
			})
			if err != nil {
				atomic.AddInt32(&errs, 1)
				t.Logf("worker error: %v", err)
			}
		}()
	}
	close(startCh)
	wg.Wait()
	if errs != 0 {
		t.Fatalf("30 concurrent transactions had %d errors", errs)
	}
	var count, maxN int
	if err := shortD.Read.QueryRowContext(ctx, `SELECT COUNT(*), MAX(n) FROM taken`).Scan(&count, &maxN); err != nil {
		t.Fatal(err)
	}
	if count != 30 || maxN != 30 {
		t.Fatalf("expected 30 distinct numbers 1..30, got count=%d max=%d", count, maxN)
	}
}
