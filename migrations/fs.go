package migrations

import "embed"

// FS embeds all SQL migration files so the binary is self-contained.
//
//go:embed *.sql
var FS embed.FS
