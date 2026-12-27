import React from 'react';
import { logClientErrorTrace } from '../utils/errorTrace';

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

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error ?? 'Erreur inattendue'),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    logClientErrorTrace('CONNECTION_DOWN', 'Uncaught React render error', error, {
      componentStack: info.componentStack,
    });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 text-slate-900">
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 shadow-xs">
            <h1 className="text-base font-semibold text-red-700">
              Erreur d’affichage de l’interface
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Une erreur inattendue est survenue pendant l’affichage de l’espace principal :
            </p>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-100 p-3 font-mono text-[11px] text-slate-800">
              {this.state.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 inline-flex w-full items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Recharger l’application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
