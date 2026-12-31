import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Something went wrong while loading StudyOrbit.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('App ErrorBoundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="page active mx-auto max-w-lg px-5 py-8">
          <div className="block">
            <div className="block-head">
              <div>
                <h2>Something went wrong</h2>
                <p>Your local study data is still saved on this device. Reload to continue.</p>
              </div>
            </div>
            <p className="fine">{this.state.message}</p>
            <div className="mt-4">
              <button
                type="button"
                className="btn primary"
                onClick={() => window.location.reload()}
              >
                Reload app
              </button>
            </div>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
