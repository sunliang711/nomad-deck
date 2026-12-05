import { Component, Suspense, type ReactNode } from 'react';
import { useI18n } from '../lib/i18n';
import { Button, LoadingState } from './UI';

class LoadBoundary extends Component<{ children: ReactNode; message: string; retry: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <div role="alert" className="space-y-3 p-6"><p>{this.props.message}</p><Button onClick={() => window.location.reload()}>{this.props.retry}</Button></div>;
    return this.props.children;
  }
}

export function DeferredContent({ children }: { children: ReactNode }) {
  const { tr } = useI18n();
  return <LoadBoundary message={tr('页面资源加载失败，请重新加载后重试。', 'Page resources failed to load. Reload to retry.')} retry={tr('重新加载', 'Reload')}><Suspense fallback={<LoadingState label={tr('正在加载页面资源…', 'Loading page resources...')} />}>{children}</Suspense></LoadBoundary>;
}
