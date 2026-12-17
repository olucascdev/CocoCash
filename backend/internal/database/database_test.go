package database

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"reflect"
	"testing"
	"testing/fstest"

	"github.com/cococash/backend/migrations"
)

func TestOpenMigrateIdempotentAndBackup(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	db, err := Open(filepath.Join(dir, "sub", "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 0; i < 2; i++ {
		if err := Migrate(ctx, db, migrations.FS); err != nil {
			t.Fatalf("migrate %d: %v", i, err)
		}
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM schema_migrations`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("schema_migrations=%d err=%v", n, err)
	}
	// Pragmas por conexão: abre várias conexões simultâneas.
	for i := 0; i < 4; i++ {
		if err := VerifyPragmas(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	// FK aplicada: venda com usuário inexistente falha.
	_, err = db.Exec(`INSERT INTO sales(id,user_id,amount_cents,source,status,sold_at,created_at,updated_at) VALUES ('s','nao-existe',100,'voice','completed','x','x','x')`)
	if err == nil {
		t.Fatal("esperava violação de FK")
	}
	// CHECK de valor positivo.
	db.Exec(`INSERT INTO users(id,email,name,password_hash,created_at) VALUES ('u','a@b.c','A','$argon2id$x','x')`)
	if _, err := db.Exec(`INSERT INTO sales(id,user_id,amount_cents,source,status,sold_at,created_at,updated_at) VALUES ('s','u',0,'voice','completed','x','x','x')`); err == nil {
		t.Fatal("esperava violação de CHECK amount_cents > 0")
	}
	if _, err := db.Exec(`INSERT INTO sales(id,user_id,amount_cents,source,status,sold_at,created_at,updated_at) VALUES ('s','u',100,'voice','completed','x','x','x')`); err != nil {
		t.Fatal(err)
	}

	dest := filepath.Join(dir, "backup.db")
	if err := Backup(ctx, db, dest); err != nil {
		t.Fatal(err)
	}
	if err := Backup(ctx, db, dest); err == nil {
		t.Fatal("backup não deve sobrescrever destino existente")
	}
	restored, err := Open(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if err := IntegrityCheck(ctx, restored); err != nil {
		t.Fatal(err)
	}
	if err := restored.QueryRow(`SELECT COUNT(*) FROM sales`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("restaurado sales=%d err=%v", n, err)
	}
}

func TestV2MigrationPreservesExistingSales(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "v1.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	body, err := fs.ReadFile(migrations.FS, "0001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, db, fstest.MapFS{"0001_init.sql": &fstest.MapFile{Data: body}}); err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO users(id,email,name,password_hash,created_at) VALUES
		('u1','one@example.com','One','$argon2id$test','2026-01-01T00:00:00.000Z'),
		('u2','two@example.com','Two','$argon2id$test','2026-01-01T00:00:00.000Z')`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO sales(id,user_id,amount_cents,source,status,sold_at,created_at,updated_at,canceled_at) VALUES
		('s1','u1',123,'manual','completed','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',NULL),
		('s2','u2',456,'voice','canceled','2026-01-02T00:00:00.000Z','2026-01-02T00:00:00.000Z','2026-01-02T00:00:00.000Z','2026-01-02T01:00:00.000Z')`)
	if err != nil {
		t.Fatal(err)
	}
	before := saleRows(t, db)
	if err := Migrate(ctx, db, migrations.FS); err != nil {
		t.Fatal(err)
	}
	if after := saleRows(t, db); !reflect.DeepEqual(before, after) {
		t.Fatalf("sales changed: before=%v after=%v", before, after)
	}
	rows, err := db.Query(`SELECT role,billing_exempt FROM users ORDER BY id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var role string
		var exempt int
		if err := rows.Scan(&role, &exempt); err != nil {
			t.Fatal(err)
		}
		if role != "client" || exempt != 1 {
			t.Fatalf("old account role=%q exempt=%d", role, exempt)
		}
		count++
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("accounts=%d", count)
	}
}

func saleRows(t *testing.T, db interface {
	Query(string, ...any) (*sql.Rows, error)
}) [][]any {
	t.Helper()
	rows, err := db.Query(`SELECT id,user_id,amount_cents,source,external_id,payment_method,transcription,status,sold_at,created_at,updated_at,canceled_at FROM sales ORDER BY id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var result [][]any
	for rows.Next() {
		var id, userID, source, status, soldAt, createdAt, updatedAt string
		var amount int
		var externalID, paymentMethod, transcription, canceledAt sql.NullString
		if err := rows.Scan(&id, &userID, &amount, &source, &externalID, &paymentMethod, &transcription, &status, &soldAt, &createdAt, &updatedAt, &canceledAt); err != nil {
			t.Fatal(err)
		}
		result = append(result, []any{id, userID, amount, source, externalID, paymentMethod, transcription, status, soldAt, createdAt, updatedAt, canceledAt})
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return result
}
