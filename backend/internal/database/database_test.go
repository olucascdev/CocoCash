package database

import (
	"context"
	"path/filepath"
	"testing"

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
	if err := db.QueryRow(`SELECT COUNT(*) FROM schema_migrations`).Scan(&n); err != nil || n != 1 {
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
