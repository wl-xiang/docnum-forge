import React from 'react'
import { Button } from './ui'

interface Props {
  children: React.ReactNode
  resetKey?: string
}

interface State {
  hasError: boolean
  message: string
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(err: Error): State {
    return { hasError: true, message: err && err.message ? err.message : String(err) }
  }

  componentDidCatch(): void {
    // Intentionally avoid sending telemetry anywhere (fully offline environment).
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: '' })
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="card card-padded" style={{ maxWidth: 640, margin: 'var(--s-8) auto' }} data-testid="error-boundary">
          <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 'var(--s-2)' }}>当前模块显示出现异常</div>
          <div style={{ color: 'var(--fg-muted)', fontSize: 13, marginBottom: 'var(--s-4)' }}>
            系统已拦截异常，未导致整页白屏。您可以重试渲染当前模块，或刷新页面。错误摘要：{this.state.message}
          </div>
          <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
            <Button variant="primary" onClick={() => this.setState({ hasError: false, message: '' })}>
              重试渲染
            </Button>
            <Button variant="secondary" onClick={() => window.location.reload()}>
              刷新页面
            </Button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
