// Command admin executa tarefas administrativas controladas (spec §11):
//
//	admin create-user --email E --name N [--role admin]   (senha lida do stdin)
//	admin set-password --email E                          (senha lida do stdin)
//
// --email aceita e-mail ou telefone. --role admin só cria o primeiro administrador.
//
// A senha nunca é aceita por argumento nem variável de ambiente (evita histórico do
// shell e /proc/<pid>/cmdline) e não há senha padrão. Em terminal interativo a senha
// é lida sem eco e pedida duas vezes; em pipe, lê-se a primeira linha do stdin.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"golang.org/x/term"

	"github.com/cococash/backend/internal/auth"
	"github.com/cococash/backend/internal/database"
	"github.com/cococash/backend/migrations"
)

const usage = `uso:
  admin create-user --email <email|telefone> --name <nome> [--role client|admin] [--db <caminho>]
  admin set-password --email <email|telefone> [--db <caminho>]

A senha é lida do stdin (mínimo 10 caracteres). O banco padrão vem de SQLITE_PATH
(ou /data/cococash.db).`

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, "erro:", err)
		os.Exit(1)
	}
}

func run(args []string, stdin *os.File, out io.Writer) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	cmd := args[0]
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(out)
	email := fs.String("email", "", "e-mail ou telefone do usuário")
	role := fs.String("role", auth.RoleClient, "client ou admin (só o primeiro)")
	name := fs.String("name", "", "nome de exibição")
	defDB := os.Getenv("SQLITE_PATH")
	if defDB == "" {
		defDB = "/data/cococash.db"
	}
	dbPath := fs.String("db", defDB, "caminho do SQLite")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("argumentos inesperados: %v (a senha deve vir pelo stdin)", fs.Args())
	}
	switch cmd {
	case "create-user":
		if *email == "" || *name == "" || (*role != auth.RoleClient && *role != auth.RoleAdmin) {
			return errors.New(usage)
		}
	case "set-password":
		if *email == "" {
			return errors.New(usage)
		}
	default:
		return errors.New(usage)
	}

	password, err := readPassword(stdin, out)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := database.Open(*dbPath)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := database.Migrate(ctx, db, migrations.FS); err != nil {
		return err
	}
	switch cmd {
	case "create-user":
		create := auth.CreateUser
		if *role == auth.RoleAdmin {
			create = auth.CreateAdmin
		}
		u, err := create(ctx, db, *email, *name, password, time.Now())
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "usuário criado: id=%s login=%s papel=%s\n", u.ID, u.Email, u.Role)
	case "set-password":
		if err := auth.SetPassword(ctx, db, *email, password, time.Now()); err != nil {
			return err
		}
		fmt.Fprintln(out, "senha atualizada; sessões anteriores revogadas")
	}
	return nil
}

func readPassword(stdin *os.File, out io.Writer) (string, error) {
	fd := int(stdin.Fd())
	if term.IsTerminal(fd) {
		fmt.Fprint(out, "Senha: ")
		p1, err := term.ReadPassword(fd)
		fmt.Fprintln(out)
		if err != nil {
			return "", err
		}
		fmt.Fprint(out, "Confirme a senha: ")
		p2, err := term.ReadPassword(fd)
		fmt.Fprintln(out)
		if err != nil {
			return "", err
		}
		if string(p1) != string(p2) {
			return "", errors.New("as senhas não conferem")
		}
		return validate(string(p1))
	}
	line, err := bufio.NewReader(io.LimitReader(stdin, 4096)).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	return validate(strings.TrimRight(line, "\r\n"))
}

func validate(p string) (string, error) {
	if p == "" {
		return "", errors.New("senha vazia: forneça a senha pelo stdin")
	}
	if len(p) < auth.MinPasswordLen {
		return "", fmt.Errorf("a senha deve ter pelo menos %d caracteres", auth.MinPasswordLen)
	}
	return p, nil
}
