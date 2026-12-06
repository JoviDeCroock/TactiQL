import { Component, type ComponentChildren } from 'preact';

interface Props {
  children: ComponentChildren;
  onRetry: () => void;
}

/** Shows a failed first load (offline, rate limited) with a Retry button. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  retry = () => {
    this.props.onRetry();
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <p role="alert">
        Could not load: {this.state.error.message} <button onClick={this.retry}>Retry</button>
      </p>
    );
  }
}
