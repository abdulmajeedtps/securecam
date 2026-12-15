// Catches render errors so one broken screen or tile shows a "Retry" card instead of closing the app.
import React from 'react';
import { Text, View } from 'react-native';
import { Btn, C, S } from './ui';

type Props = { children: React.ReactNode; label?: string; compact?: boolean; onReset?: () => void };

export default class SafeBoundary extends React.Component<Props, { error: Error | null; key: number }> {
  state = { error: null as Error | null, key: 0 };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.warn(`[HomeCam] ${this.props.label ?? 'view'} crashed:`, error?.message);
  }

  retry = () => {
    this.setState((s) => ({ error: null, key: s.key + 1 }));
    this.props.onReset?.();
  };

  render() {
    if (!this.state.error) return <React.Fragment key={this.state.key}>{this.props.children}</React.Fragment>;
    if (this.props.compact) {
      return (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' }}>
          <Text style={{ color: C.muted, fontSize: 13 * S, marginBottom: 8 }}>Video error</Text>
          <Btn small label="Retry" onPress={this.retry} />
        </View>
      );
    }
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 * S }}>
        <Text style={{ color: C.text, fontSize: 20 * S, fontWeight: '700', marginBottom: 6 }}>Something went wrong</Text>
        <Text style={{ color: C.muted, fontSize: 13 * S, marginBottom: 16, textAlign: 'center' }} numberOfLines={3}>
          {this.state.error.message}
        </Text>
        <Btn kind="primary" label="Retry" onPress={this.retry} hasTVPreferredFocus />
      </View>
    );
  }
}
