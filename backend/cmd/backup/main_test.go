package main

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/cococash/backend/internal/database"
)

func TestBackupDuringWrites(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "live.db")
	backupDir := filepath.Join(dir, "backups")
	db, err := database.Open(source)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE records (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	started := make(chan struct{})
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ctx.Err() == nil; i++ {
			if _, err := db.ExecContext(ctx, `INSERT INTO records(value) VALUES ('written')`); err != nil && !errors.Is(err, context.Canceled) {
				return
			}
			if i == 0 {
				close(started)
			}
		}
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		cancel()
		wg.Wait()
		t.Fatal("writer did not start")
	}
	now := time.Date(2026, 12, 14, 17, 0, 0, 0, time.UTC)
	path, err := create(context.Background(), source, backupDir, 7, now)
	cancel()
	wg.Wait()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "cococash-20261214-170000.db" {
		t.Fatal(path)
	}
	if err := verify(context.Background(), path); err != nil {
		t.Fatal(err)
	}
	snapshot, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := snapshot.QueryRow(`SELECT count(*) FROM records`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	_ = snapshot.Close()
	if count < 1 {
		t.Fatal("snapshot missed existing writes")
	}
	stat, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if stat.Mode().Perm() != 0600 {
		t.Fatalf("backup mode: %o", stat.Mode().Perm())
	}
	if info, err := os.Stat(backupDir); err != nil || info.Mode().Perm() != 0700 {
		t.Fatalf("directory mode: %v %v", info, err)
	}
	if _, err := create(context.Background(), source, backupDir, 7, now); err == nil {
		t.Fatal("expected collision error")
	}
}

func TestPruneOnlyMatchingOldBackups(t *testing.T) {
	dir := t.TempDir()
	names := []string{"cococash-20261201-000000.db", "cococash-20261213-000000.db", "other-20261201-000000.db", "cococash-20261201-000000.db.bak", "cococash-invalid.db"}
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := prune(dir, 7, time.Date(2026, 12, 14, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	for i, name := range names {
		_, err := os.Stat(filepath.Join(dir, name))
		if i == 0 && !errors.Is(err, os.ErrNotExist) {
			t.Errorf("old backup kept: %v", err)
		}
		if i > 0 && err != nil {
			t.Errorf("unrelated or recent file removed: %s: %v", name, err)
		}
	}
}

func TestVerifyRejectsInvalidBackup(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bad.db")
	if err := os.WriteFile(path, []byte("not sqlite"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := verify(context.Background(), path); err == nil {
		t.Fatal("expected integrity error")
	}
}
