package model

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	RoleSuperAdmin     = "super_admin"
	RoleWorkspaceAdmin = "workspace_admin"
	RoleMember         = "member"

	WorkspaceActive   = "active"
	WorkspaceDisabled = "disabled"

	TemplateActive   = "active"
	TemplateArchived = "archived"

	StatusPending   = "pending"
	StatusApproved  = "approved"
	StatusRejected  = "rejected"
	StatusCancelled = "cancelled"
	StatusVoided    = "voided"

	NumberAvailable = "available"
	NumberReserved  = "reserved"
	NumberAllocated = "allocated"
)

var usernameRe = regexp.MustCompile(`^[a-z0-9_.-]{4,32}$`)

func NormalizeUsername(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func ValidUsername(s string) bool {
	return usernameRe.MatchString(s)
}

func RuneLen(s string) int { return utf8.RuneCountInString(s) }

func ValidStatus(s string) bool {
	switch s {
	case StatusPending, StatusApproved, StatusRejected, StatusCancelled, StatusVoided:
		return true
	}
	return false
}

func StatusLabel(s string) string {
	switch s {
	case StatusPending:
		return "待审核"
	case StatusApproved:
		return "已通过"
	case StatusRejected:
		return "已驳回"
	case StatusCancelled:
		return "已撤销"
	case StatusVoided:
		return "已作废"
	}
	return s
}

func NormalizeMemberRole(s string) string {
	v := strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(s)), ""))
	switch v {
	case "workspace_admin", "admin", "工作区管理员", "部门管理员", "管理员":
		return RoleWorkspaceAdmin
	case "member", "user", "成员", "普通用户", "":
		return RoleMember
	}
	return ""
}

// NormalizeImportRole maps user-import role labels to canonical roles.
func NormalizeImportRole(s string) (string, bool) {
	v := strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(s)), ""))
	switch v {
	case "超级管理员", "超管", "super_admin", "system_admin":
		return RoleSuperAdmin, true
	case "部门管理员", "工作区管理员", "管理员", "admin", "workspace_admin":
		return RoleWorkspaceAdmin, true
	case "普通用户", "成员", "user", "member", "":
		return RoleMember, true
	}
	return "", false
}

type User struct {
	ID           int64  `json:"id"`
	Username     string `json:"username"`
	DisplayName  string `json:"displayName"`
	IsSuperAdmin bool   `json:"isSuperAdmin"`
	IsActive     bool   `json:"isActive"`
	TokenVersion int64  `json:"-"`
	CreatedAt    string `json:"createdAt"`
	UpdatedAt    string `json:"updatedAt"`
	PasswordHash string `json:"-"`
	// SeedBatchID 非空表示该账号由「生成测试数据」创建；IsTest 供前端展示「测试」标记。
	SeedBatchID *int64 `json:"-"`
	IsTest      bool   `json:"isTest"`
	// WorkspaceRoles 该账号在各工作区中的实际角色，用于「用户管理」列表准确展示角色权限。
	WorkspaceRoles []UserWorkspaceRole `json:"workspaceRoles,omitempty"`
}

// UserWorkspaceRole 账号在单个工作区中的角色。
type UserWorkspaceRole struct {
	WorkspaceID   int64  `json:"workspaceId"`
	WorkspaceName string `json:"workspaceName"`
	Role          string `json:"role"` // workspace_admin | member
}

type Workspace struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Status      string `json:"status"`
	MyRole      string `json:"myRole,omitempty"` // super_admin | workspace_admin | member
	IsAdmin     bool   `json:"isAdmin"`          // can administer this workspace
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
	// SeedBatchID 非空表示该工作区由「生成测试数据」创建；IsTest 供前端展示「测试」标记。
	SeedBatchID *int64 `json:"-"`
	IsTest      bool   `json:"isTest"`
}

type Member struct {
	WorkspaceID int64  `json:"workspaceId"`
	UserID      int64  `json:"userId"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Role        string `json:"role"`
	IsActive    bool   `json:"isActive"`
	CreatedAt   string `json:"createdAt"`
}

type Template struct {
	ID          int64   `json:"id"`
	WorkspaceID int64   `json:"workspaceId"`
	Name        string  `json:"name"`
	Blocks      []Block `json:"blocks"`
	BlocksJSON  string  `json:"-"`
	Sample      string  `json:"sample"`
	PadWidth    int     `json:"padWidth"`
	MaxNumber   int64   `json:"maxNumber"`
	Status      string  `json:"status"`
	CreatedBy   int64   `json:"createdBy"`
	CreatedAt   string  `json:"createdAt"`
	UpdatedAt   string  `json:"updatedAt"`
	// SeedBatchID 非空表示该模板由「生成测试数据」创建；IsTest 供前端展示「测试」标记。
	SeedBatchID *int64 `json:"-"`
	IsTest      bool   `json:"isTest"`
}

type TemplateRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

type Application struct {
	ID             int64       `json:"id"`
	WorkspaceID    int64       `json:"workspaceId"`
	TemplateID     int64       `json:"templateId"`
	Template       TemplateRef `json:"template"`
	Number         int64       `json:"number"`
	Display        string      `json:"display"`
	Title          string      `json:"title"`
	Remark         string      `json:"remark"`
	VoidReason     string      `json:"voidReason,omitempty"`
	ApplicantID    *int64      `json:"applicantId"`
	ApplicantName  string      `json:"applicantName"`
	ApplicantAcct  string      `json:"applicantAccount,omitempty"`
	BlocksSnapshot string      `json:"blocksSnapshot"`
	Status         string      `json:"status"`
	ReviewComment  string      `json:"reviewComment"`
	ReviewedBy     *int64      `json:"reviewedBy"`
	ReviewerName   string      `json:"reviewerName"`
	ReviewedAt     *string     `json:"reviewedAt"`
	AppliedAt      string      `json:"appliedAt"`
	IsImported     bool        `json:"isImported"`
	IdempotencyKey string      `json:"-"`
	CreatedAt      string      `json:"createdAt"`
	UpdatedAt      string      `json:"updatedAt"`
	Replayed       bool        `json:"replayed,omitempty"`
	// SeedBatchID 非空表示该申请由「生成测试数据」创建；IsTest 供前端展示「测试」标记。
	SeedBatchID *int64 `json:"-"`
	IsTest      bool   `json:"isTest"`
}

type PoolStat struct {
	TemplateID       int64   `json:"templateId"`
	TemplateName     string  `json:"templateName"`
	WorkspaceID      int64   `json:"workspaceId"`
	NextNumber       int64   `json:"nextNumber"`
	AllocatedCount   int64   `json:"allocatedCount"`
	ReservedCount    int64   `json:"reservedCount"`
	AvailableCount   int64   `json:"availableCount"`
	AvailableNumbers []int64 `json:"availableNumbers"`
	MaxNumber        int64   `json:"maxNumber"`
	Status           string  `json:"status"`
	PlaceholderCount int64   `json:"placeholderCount"`
}

type AuditLog struct {
	ID            int64  `json:"id"`
	WorkspaceID   *int64 `json:"workspaceId"`
	WorkspaceName string `json:"workspaceName"`
	ActorID       *int64 `json:"actorId"`
	ActorName     string `json:"actorName"`
	Action        string `json:"action"`
	TargetType    string `json:"targetType"`
	TargetID      *int64 `json:"targetId"`
	Detail        string `json:"detail"`
	IP            string `json:"ip"`
	CreatedAt     string `json:"createdAt"`
}

type SeedBatch struct {
	ID               int64  `json:"id"`
	CreatedBy        int64  `json:"createdBy"`
	Config           string `json:"config"`
	WorkspaceIDs     string `json:"-"`
	UserIDs          string `json:"-"`
	TemplateIDs      string `json:"-"`
	ApplicationIDs   string `json:"-"`
	CreatedAt        string `json:"createdAt"`
	WorkspaceCount   int    `json:"workspaceCount"`
	UserCount        int    `json:"userCount"`
	TemplateCount    int    `json:"templateCount"`
	ApplicationCount int    `json:"applicationCount"`
}

type Page[T any] struct {
	Items    []T   `json:"items"`
	Total    int64 `json:"total"`
	Page     int   `json:"page"`
	PageSize int   `json:"pageSize"`
}

// User import models

type UserPreviewRow struct {
	Row         int      `json:"row"`
	DisplayName string   `json:"displayName"`
	Username    string   `json:"username"`
	Workspace   string   `json:"workspace"`
	RoleInput   string   `json:"roleInput"`
	Role        string   `json:"role"`
	RoleLabel   string   `json:"roleLabel"`
	Result      string   `json:"result"` // pass | warning | fail
	Message     string   `json:"message"`
	Errors      []string `json:"errors"`
	Warnings    []string `json:"warnings"`
	WorkspaceID *int64   `json:"-"`
	GrantSuper  bool     `json:"-"`
}

type UserImportPreview struct {
	Token           string           `json:"previewToken"`
	ExpiresAt       string           `json:"expiresAt"`
	TotalRows       int              `json:"totalRows"`
	PassCount       int              `json:"passCount"`
	WarningCount    int              `json:"warningCount"`
	FailCount       int              `json:"failCount"`
	ValidCount      int              `json:"validCount"`
	SuperAdminCount int              `json:"superAdminCount"`
	SkippedExamples int              `json:"skippedExamples"`
	Rows            []UserPreviewRow `json:"rows"`
}

type ImportedCredential struct {
	Username        string `json:"username"`
	DisplayName     string `json:"displayName"`
	InitialPassword string `json:"initialPassword"`
}

type UserImportFailure struct {
	Row      int    `json:"row"`
	Username string `json:"username"`
	Reason   string `json:"reason"`
}

type UserImportCommitResult struct {
	ImportedCount   int                  `json:"importedCount"`
	SkippedCount    int                  `json:"skippedCount"`
	FailedCount     int                  `json:"failedCount"`
	Failures        []UserImportFailure  `json:"failures"`
	Credentials     []ImportedCredential `json:"credentials"`
	AllOrNothing    bool                 `json:"allOrNothing"`
	ElapsedMs       int64                `json:"elapsedMs"`
	PreviewToken    string               `json:"previewToken"`
	ReportAvailable bool                 `json:"reportAvailable"`
	Replayed        bool                 `json:"replayed"`
}

// History import models

type HistoryPreviewRow struct {
	Row           int      `json:"row"`
	Seq           int64    `json:"seq"`
	SeqValid      bool     `json:"-"`
	Display       string   `json:"display"`
	Title         string   `json:"title"`
	ApplicantName string   `json:"applicantName"`
	ApplicantAcct string   `json:"applicantAccount"`
	AppliedAt     string   `json:"appliedAt"`
	ApprovedAt    string   `json:"approvedAt"`
	AppliedRaw    string   `json:"appliedRaw"`
	ApprovedRaw   string   `json:"approvedRaw"`
	Result        string   `json:"result"` // pass | warning | fail
	Message       string   `json:"message"`
	Errors        []string `json:"errors"`
	Warnings      []string `json:"warnings"`
	ApplicantID   *int64   `json:"-"`
	DisplayRender string   `json:"-"`
	AppliedTime   string   `json:"-"`
	ApprovedTime  string   `json:"-"`
}

type HistoryImportPreview struct {
	Token                     string              `json:"previewToken"`
	ExpiresAt                 string              `json:"expiresAt"`
	WorkspaceID               int64               `json:"workspaceId"`
	TemplateID                int64               `json:"templateId"`
	TemplateName              string              `json:"templateName"`
	TotalRows                 int                 `json:"totalRows"`
	PassCount                 int                 `json:"passCount"`
	WarningCount              int                 `json:"warningCount"`
	FailCount                 int                 `json:"failCount"`
	ValidCount                int                 `json:"validCount"`
	SkippedExamples           int                 `json:"skippedExamples"`
	EstimatedPlaceholderCount int64               `json:"estimatedPlaceholderCount"`
	Rows                      []HistoryPreviewRow `json:"rows"`
}

type HistoryCommitFailure struct {
	Row    int    `json:"row"`
	Seq    int64  `json:"seq"`
	Reason string `json:"reason"`
}

type HistoryImportCommitResult struct {
	TemplateID       int64                  `json:"templateId"`
	ImportedCount    int                    `json:"importedCount"`
	SkippedCount     int                    `json:"skippedCount"`
	FailedCount      int                    `json:"failedCount"`
	CursorBefore     int64                  `json:"cursorBefore"`
	CursorAfter      int64                  `json:"cursorAfter"`
	Failures         []HistoryCommitFailure `json:"failures"`
	ElapsedMs        int64                  `json:"elapsedMs"`
	Replayed         bool                   `json:"replayed"`
	PlaceholderCount int64                  `json:"placeholderCount"`
}

// ApplicationExportRow is a row of the ledger export.
type ApplicationExportRow struct {
	RowIndex     int
	Display      string
	TemplateName string
	Title        string
	Applicant    string
	AppliedAt    string
	Reviewer     string
	ApprovedAt   string
	Status       string
	Comment      string
	Source       string
}
