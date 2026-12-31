package audit

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/wl-xiang/docnum-forge/internal/db"
)

const (
	AuthLoginSuccess   = "auth.login_success"
	AuthLoginFailed    = "auth.login_failed"
	AuthLogout         = "auth.logout"
	AuthChangePassword = "auth.change_password"

	UserCreate        = "user.create"
	UserUpdate        = "user.update"
	UserDisable       = "user.disable"
	UserEnable        = "user.enable"
	UserResetPassword = "user.reset_password"
	UserGrantSuper    = "user.grant_super"
	UserRevokeSuper   = "user.revoke_super"
	UserDelete        = "user.delete"
	UserImport        = "user.import"

	WorkspaceCreate = "workspace.create"
	WorkspaceUpdate = "workspace.update"

	MemberAdd        = "member.add"
	MemberRemove     = "member.remove"
	MemberRoleChange = "member.role_change"

	TemplateCreate    = "template.create"
	TemplateUpdate    = "template.update"
	TemplateArchive   = "template.archive"
	TemplateUnarchive = "template.unarchive"
	TemplateClone     = "template.clone"

	AppCreate  = "application.create"
	AppUpdate  = "application.update"
	AppCancel  = "application.cancel"
	AppApprove = "application.approve"
	AppReject  = "application.reject"
	AppVoid    = "application.void"

	NumberImportHistory = "number.import_history"
	NumberCursorFix     = "number.cursor_fix"

	ExportGenerate = "export.generate"

	SystemSetup        = "system.setup"
	SystemSeedData     = "system.seed_data"
	SystemPurgeSeed    = "system.purge_seed"
	SystemBackup       = "system.backup"
	SystemAuditCleanup = "system.audit_cleanup"
)

type Entry struct {
	WorkspaceID *int64
	ActorID     *int64
	Action      string
	TargetType  string
	TargetID    *int64
	Detail      any
	IP          string
	CreatedAt   string // UTC RFC3339; filled by caller or default now
}

func redactValue(key string, v any) any {
	lk := strings.ToLower(key)
	if strings.Contains(lk, "password") || strings.Contains(lk, "secret") ||
		lk == "token" || lk == "jwt" || lk == "authorization" || strings.HasSuffix(lk, "token") {
		return "***"
	}
	switch val := v.(type) {
	case map[string]any:
		return RedactMap(val)
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = redactValue("", item)
		}
		return out
	default:
		return v
	}
}

// RedactMap returns a deep copy with sensitive fields replaced by ***.
func RedactMap(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = redactValue(k, v)
	}
	return out
}

func sanitizeDetail(detail any) string {
	if detail == nil {
		return "{}"
	}
	// Round-trip through JSON to normalize typed maps/structs, then redact.
	raw, err := json.Marshal(detail)
	if err != nil {
		return `{"summary":"detail serialization failed"}`
	}
	var generic any
	if err := json.Unmarshal(raw, &generic); err != nil {
		return `{"summary":"detail decode failed"}`
	}
	switch val := generic.(type) {
	case map[string]any:
		clean, err := json.Marshal(RedactMap(val))
		if err != nil {
			return "{}"
		}
		return string(clean)
	default:
		out := map[string]any{"value": redactValue("", val)}
		clean, _ := json.Marshal(out)
		return string(clean)
	}
}

// Write inserts an append-only audit row using the provided querier.
// Always pass the active transaction's querier inside business transactions.
func Write(ctx context.Context, q db.Querier, e Entry) error {
	detail := sanitizeDetail(e.Detail)
	_, err := q.ExecContext(ctx, `INSERT INTO audit_logs
		(workspace_id, actor_id, action, target_type, target_id, detail, ip, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		e.WorkspaceID, e.ActorID, e.Action, e.TargetType, e.TargetID, detail, e.IP, e.CreatedAt)
	return err
}
