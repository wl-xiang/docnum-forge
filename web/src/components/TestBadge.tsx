import { Tooltip } from './Tooltip'

/**
 * 「测试」标记：凡由「生成测试数据」模块生成的工作区、用户、模板与申请，
 * 在各列表中统一带上该标记，避免与真实业务数据混淆。
 * 说明文案走自绘 Tooltip，不使用原生 title 属性（与全站「零原生 title」约束一致）。
 */
export function TestBadge({ show }: { show?: boolean }) {
  if (!show) return null
  return (
    <Tooltip label="由「生成测试数据」模块生成的样例数据" placement="bottom" delay={240}>
      <span className="badge badge-test">测试</span>
    </Tooltip>
  )
}
