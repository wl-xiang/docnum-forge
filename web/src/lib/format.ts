function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  return (
    d.getFullYear() +
    '-' +
    pad2(d.getMonth() + 1) +
    '-' +
    pad2(d.getDate()) +
    ' ' +
    pad2(d.getHours()) +
    ':' +
    pad2(d.getMinutes()) +
    ':' +
    pad2(d.getSeconds())
  )
}

export function formatShortTime(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}

export type BadgeKind = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'test'

export const STATUS_META: Record<string, { label: string; badge: BadgeKind }> = {
  pending: { label: '待审核', badge: 'warning' },
  approved: { label: '已通过', badge: 'success' },
  rejected: { label: '已驳回', badge: 'danger' },
  cancelled: { label: '已撤销', badge: 'neutral' },
  voided: { label: '已作废', badge: 'danger' },
  active: { label: '启用中', badge: 'success' },
  archived: { label: '已归档', badge: 'neutral' },
  disabled: { label: '已停用', badge: 'danger' },
}

export function statusLabel(status: string): string {
  return STATUS_META[status] ? STATUS_META[status].label : status
}

export function roleLabel(role?: string): string {
  switch (role) {
    case 'super_admin':
      return '超级管理员'
    case 'workspace_admin':
      return '工作区管理员'
    case 'member':
      return '普通成员'
    default:
      return role || '—'
  }
}

export const AUDIT_ACTIONS: Array<{ value: string; label: string }> = [
  { value: 'auth.login_success', label: '登录成功' },
  { value: 'auth.login_failed', label: '登录失败' },
  { value: 'auth.logout', label: '退出登录' },
  { value: 'auth.change_password', label: '修改密码' },
  { value: 'user.create', label: '新建用户' },
  { value: 'user.update', label: '更新用户' },
  { value: 'user.disable', label: '停用用户' },
  { value: 'user.enable', label: '启用用户' },
  { value: 'user.reset_password', label: '重置密码' },
  { value: 'user.grant_super', label: '授予超管' },
  { value: 'user.revoke_super', label: '撤销超管' },
  { value: 'user.import', label: '批量导入用户' },
  { value: 'workspace.create', label: '新建工作区' },
  { value: 'workspace.update', label: '更新工作区' },
  { value: 'member.add', label: '添加成员' },
  { value: 'member.remove', label: '移除成员' },
  { value: 'member.role_change', label: '变更成员角色' },
  { value: 'template.create', label: '新建模板' },
  { value: 'template.update', label: '修改模板' },
  { value: 'template.archive', label: '归档模板' },
  { value: 'template.unarchive', label: '取消归档模板' },
  { value: 'template.clone', label: '克隆模板' },
  { value: 'application.create', label: '申请文号' },
  { value: 'application.update', label: '修改申请' },
  { value: 'application.cancel', label: '撤销申请' },
  { value: 'application.approve', label: '审核通过' },
  { value: 'application.reject', label: '审核驳回' },
  { value: 'application.void', label: '作废文号' },
  { value: 'number.import_history', label: '历史文号导入' },
  { value: 'number.cursor_fix', label: '游标校准' },
  { value: 'export.generate', label: '导出台账' },
  { value: 'system.setup', label: '系统初始化' },
  { value: 'system.seed_data', label: '生成测试数据' },
  { value: 'system.purge_seed', label: '清除测试数据' },
  { value: 'system.backup', label: '手动备份' },
  { value: 'system.audit_cleanup', label: '清理归档审计日志' },
]

export function auditActionLabel(action: string): string {
  for (let i = 0; i < AUDIT_ACTIONS.length; i++) {
    if (AUDIT_ACTIONS[i].value === action) return AUDIT_ACTIONS[i].label
  }
  return action
}
