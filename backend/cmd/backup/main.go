// Command backup creates and verifies consistent SQLite snapshots.
package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"

	"github.com/cococash/backend/internal/database"
	_ "modernc.org/sqlite"
)

const backupLayout = "20060102-150405"

var backupName = regexp.MustCompile(`^cococash-(\d{8}-\d{6})\.db$`)

func main() {
	if err := run(os.Args[1:], time.Now); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, now func() time.Time) error {
	if len(args) > 0 && args[0] == "verify" {
		if len(args) != 2 {
			return errors.New("usage: backup verify FILE")
		}
		return verify(context.Background(), args[1])
	}
	fs := flag.NewFlagSet("backup", flag.ContinueOnError)
	dbPath := fs.String("db", env("SQLITE_PATH", "/data/cococash.db"), "SQLite source path")
	dir := fs.String("dir", env("BACKUP_DIR", "/backups"), "backup directory")
	retention := fs.Int("retention-days", envInt("BACKUP_RETENTION_DAYS", 7), "retention in days")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 || *retention < 1 {
		return errors.New("usage: backup [-db PATH] [-dir DIR] [-retention-days N], N >= 1")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	path, err := create(ctx, *dbPath, *dir, *retention, now())
	if err != nil {
		return err
	}
	fmt.Println(path)
	return nil
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func envInt(key string, fallback int) int {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	n, err := strconv.Atoi(value)
	if err != nil {
		return -1
	}
	return n
}

func create(ctx context.Context, dbPath, dir string, retentionDays int, now time.Time) (string, error) {
	if _, err := os.Stat(dbPath); err != nil {
		return "", fmt.Errorf("source database: %w", err)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", fmt.Errorf("backup directory: %w", err)
	}
	db, err := database.Open(dbPath)
	if err != nil {
		return "", err
	}
	defer db.Close()
	path := filepath.Join(dir, "cococash-"+now.UTC().Format(backupLayout)+".db")
	if err := database.Backup(ctx, db, path); err != nil {
		return "", err
	}
	if err := verify(ctx, path); err != nil {
		_ = os.Remove(path)
		return "", fmt.Errorf("verify new backup: %w", err)
	}
	if err := prune(dir, retentionDays, now); err != nil {
		return path, fmt.Errorf("backup created, retention failed: %w", err)
	}
	return path, nil
}

func verify(ctx context.Context, path string) error {
	if _, err := os.Stat(path); err != nil {
		return err
	}
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		return err
	}
	defer db.Close()
	if err := database.IntegrityCheck(ctx, db); err != nil {
		return fmt.Errorf("backup integrity: %w", err)
	}
	return nil
}

func prune(dir string, retentionDays int, now time.Time) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	cutoff := now.UTC().AddDate(0, 0, -retentionDays)
	for _, entry := range entries {
		if !entry.Type().IsRegular() {
			continue
		}
		match := backupName.FindStringSubmatch(entry.Name())
		if match == nil {
			continue
		}
		stamp, err := time.ParseInLocation(backupLayout, match[1], time.UTC)
		if err != nil || !stamp.Before(cutoff) {
			continue
		}
		if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil {
			return err
		}
	}
	return nil
}
