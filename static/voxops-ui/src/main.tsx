import { Component, StrictMode } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class VoxOpsErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected display error while loading VoxOps AI.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('VoxOps UI ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="vox-theme-light vox-app-root p-6">
          <div className="vox-panel mx-auto my-8 max-w-lg rounded-xl p-6">
            <h1 className="vox-text text-base font-bold">VoxOps AI encountered a display error</h1>
            <p className="vox-text-secondary mt-2 text-xs leading-relaxed">
              {this.state.errorMessage}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="vox-btn-primary mt-4 cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold"
            >
              Reload VoxOps AI
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <VoxOpsErrorBoundary>
      <App />
    </VoxOpsErrorBoundary>
  </StrictMode>
);
