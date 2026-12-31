export interface Block {
  type: 'text' | 'year' | 'number' | string
  value?: string
}

export interface User {
  id: number
  username: string
  displayName: string
  isSuperAdmin: boolean
  isActive: boolean
  /** 由「生成测试数据」模块创建时为 true，前端据此展示「测试」标记 */
  isTest?: boolean
  /** 该账号在各工作区中的实际角色，用于用户管理列表准确展示角色权限 */
  workspaceRoles?: UserWorkspaceRole[]
  createdAt: string
  updatedAt: string
}

export interface UserWorkspaceRole {
  workspaceId: number
  workspaceName: string
  role: 'workspace_admin' | 'member' | string
}

export interface Workspace {
  id: number
  name: string
  description: string
  status: 'active' | 'disabled' | string
  myRole?: string
  isAdmin: boolean
  /** 由「生成测试数据」模块创建时为 true，前端据此展示「测试」标记 */
  isTest?: boolean
  createdAt: string
  updatedAt: string
}

export interface Me {
  id: number
  username: string
  displayName: string
  isSuperAdmin: boolean
  isActive: boolean
  createdAt: string
  updatedAt: string
  workspaces: Workspace[]
}

export interface Member {
  workspaceId: number
  userId: number
  username: string
  displayName: string
  role: 'workspace_admin' | 'member' | string
  isActive: boolean
  createdAt: string
}

export interface Template {
  id: number
  workspaceId: number
  name: string
  blocks: Block[]
  sample: string
  padWidth: number
  maxNumber: number
  status: 'active' | 'archived' | string
  createdBy: number
  createdAt: string
  updatedAt: string
  highlightYear?: boolean
  /** 由「生成测试数据」模块创建时为 true，前端据此展示「测试」标记 */
  isTest?: boolean
}

export interface TemplatePreview {
  valid: boolean
  errors: string[]
  render: string
  questionMark: string
  numberPosition: number
  numberCount: number
  sampleNumber: number
}

export interface TemplateRef {
  id: number
  name: string
}

export interface Application {
  id: number
  applicationId?: number
  workspaceId: number
  templateId: number
  template: TemplateRef
  number: number
  display: string
  title: string
  remark: string
  voidReason?: string
  applicantId: number | null
  applicantName: string
  applicantAccount?: string
  blocksSnapshot?: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'voided' | string
  reviewComment: string
  reviewedBy: number | null
  reviewerName: string
  reviewedAt: string | null
  appliedAt: string
  isImported: boolean
  /** 由「生成测试数据」模块创建时为 true，前端据此展示「测试」标记 */
  isTest?: boolean
  createdAt: string
  updatedAt: string
  replayed?: boolean
}

export interface PoolStat {
  templateId: number
  templateName: string
  workspaceId: number
  nextNumber: number
  allocatedCount: number
  reservedCount: number
  availableCount: number
  availableNumbers: number[]
  maxNumber: number
  status: string
  placeholderCount: number
}

export interface AuditLog {
  id: number
  workspaceId: number | null
  workspaceName: string
  actorId: number | null
  actorName: string
  action: string
  targetType: string
  targetId: number | null
  detail: string
  ip: string
  createdAt: string
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface AuthResult {
  token: string
  expiresAt: string
  user: User
}

export interface SetupStatus {
  needSetup: boolean
}

export interface UserPreviewRow {
  row: number
  displayName: string
  username: string
  workspace: string
  roleInput: string
  role: string
  roleLabel: string
  result: 'pass' | 'warning' | 'fail' | string
  message: string
  errors: string[]
  warnings: string[]
}

export interface UserImportPreview {
  previewToken: string
  expiresAt: string
  totalRows: number
  passCount: number
  warningCount: number
  failCount: number
  validCount: number
  superAdminCount: number
  skippedExamples: number
  rows: UserPreviewRow[]
}

export interface ImportedCredential {
  username: string
  displayName: string
  initialPassword: string
}

export interface UserImportFailure {
  row: number
  username: string
  reason: string
}

export interface UserImportCommitResult {
  importedCount: number
  skippedCount: number
  failedCount: number
  failures: UserImportFailure[]
  credentials: ImportedCredential[]
  allOrNothing: boolean
  elapsedMs: number
  previewToken: string
  reportAvailable: boolean
  replayed: boolean
}

export interface HistoryPreviewRow {
  row: number
  seq: number
  display: string
  title: string
  applicantName: string
  applicantAccount: string
  appliedAt: string
  approvedAt: string
  appliedRaw: string
  approvedRaw: string
  result: 'pass' | 'warning' | 'fail' | string
  message: string
  errors: string[]
  warnings: string[]
}

export interface HistoryImportPreview {
  previewToken: string
  expiresAt: string
  workspaceId: number
  templateId: number
  templateName: string
  totalRows: number
  passCount: number
  warningCount: number
  failCount: number
  validCount: number
  skippedExamples: number
  estimatedPlaceholderCount: number
  rows: HistoryPreviewRow[]
}

export interface HistoryCommitFailure {
  row: number
  seq: number
  reason: string
}

export interface HistoryImportCommitResult {
  templateId: number
  importedCount: number
  skippedCount: number
  failedCount: number
  cursorBefore: number
  cursorAfter: number
  failures: HistoryCommitFailure[]
  elapsedMs: number
  replayed: boolean
  placeholderCount: number
}

export interface BatchReviewItemResult {
  id: number
  ok: boolean
  message: string
  number?: number
}

export interface BatchReviewResult {
  succeeded: number
  failed: number
  results: BatchReviewItemResult[]
}

export interface BackupFileInfo {
  fileName: string
  filePath: string
  size: number
  modTime: string
}

export interface AuditCleanupResult {
  deletedCount: number
  cutoff: string
  archiveFile: string
}

export interface SeedBatchInfo {
  id: number
  createdBy: number
  config: unknown
  workspaces: number
  users: number
  templates: number
  applications: number
  createdAt: string
}

export interface SeedStatusResponse {
  enabled: boolean
  exists: boolean
  batches: number
  latest: SeedBatchInfo | null
}

export interface SeedConfigInput {
  workspaces: number
  usersPerWorkspace: number
  templatesPerWorkspace: number
  applicationsPerTemplate: number
  seed: number
}

export interface SeedGenerateResult {
  batchId: number
  workspaces: number
  users: number
  templates: number
  applications: number
  availableNumbers: number
  elapsedMs: number
  sampleAccounts: string[]
  seedPassword: string
}

export interface PurgeSeedResult {
  deletedBatch: number
  deletedApplications: number
  deletedNumbers: number
  deletedSequences: number
  deletedTemplates: number
  deletedMembers: number
  deletedWorkspaces: number
  deletedUsers: number
}
