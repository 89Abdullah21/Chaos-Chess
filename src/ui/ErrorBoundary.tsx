import { Component, type ReactNode } from 'react';

/** If a screen fails to draw, offer a way back instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="handoff menu-theme">
        <div className="handoff-card">
          <h2>Something went wrong</h2>
          <p className="muted">The game hit an unexpected problem. Reload to return to the menu.</p>
          <div className="handoff-actions">
            <button className="btn primary big" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
