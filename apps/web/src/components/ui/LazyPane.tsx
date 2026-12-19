import { Component, type ComponentType, lazy, type ReactNode, Suspense, useState } from "react";
import { Button } from "./Button.tsx";

export type PaneLoader<Props> = () => Promise<{ default: ComponentType<Props> }>;

class PaneBoundary extends Component<
  { children: ReactNode; error: string; fallbackHeader?: ReactNode; retry: () => void; retried: boolean },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="space-y-3 p-5">
        {this.props.fallbackHeader}
        <p role="alert">{this.props.error}</p>
        <Button onClick={this.props.retry}>Retry</Button>
        {this.props.retried && <Button onClick={() => window.location.reload()}>Reload the page</Button>}
      </div>
    ) : (
      this.props.children
    );
  }
}

export function LazyPane<Props extends object>({
  load,
  loading,
  error,
  fallbackHeader,
  paneProps,
}: {
  load: PaneLoader<Props>;
  loading: string;
  error: string;
  fallbackHeader?: ReactNode;
  paneProps: Props;
}) {
  const [attempt, setAttempt] = useState(() => ({ Pane: lazy(load), number: 0 }));
  const Pane = attempt.Pane;
  return (
    <PaneBoundary
      key={attempt.number}
      error={error}
      fallbackHeader={fallbackHeader}
      retried={attempt.number > 0}
      retry={() => setAttempt((a) => ({ Pane: lazy(load), number: a.number + 1 }))}
    >
      <Suspense
        fallback={
          <div className="space-y-3 p-5">
            {fallbackHeader}
            <p role="status">{loading}</p>
          </div>
        }
      >
        <Pane {...paneProps} />
      </Suspense>
    </PaneBoundary>
  );
}
