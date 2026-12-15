// UI kit that works with touch, mouse and TV remotes (D-pad focus highlight).
// One dark "night watch" theme: deep navy surfaces, cyan accent, amber alerts, red LIVE badges.
import React, { useState } from 'react';
import {
  Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View,
  type PressableProps, type StyleProp, type TextStyle, type ViewStyle,
} from 'react-native';

export const C = {
  bg: '#0A0E14',
  panel: '#0F141C',
  card: '#121821',
  cardHi: '#1A2230',
  line: '#1C2532',
  lineHi: '#2B394C',
  accent: '#38BDF8',
  accentInk: '#04202E',
  accentSoft: '#16283A',
  text: '#E6EDF5',
  muted: '#8FA0B3',
  faint: '#4B5A6B',
  danger: '#EF4444',
  live: '#DC2626',
  ok: '#22C55E',
  warn: '#F59E0B',
  glass: 'rgba(15,20,28,0.82)',
};

export const isTV = Platform.isTV;
export const isWeb = Platform.OS === 'web';
export const S = isTV ? 1.25 : 1; // larger text on TVs
export const PAD_X = isTV ? 48 : 16;

/** One color per event type, used for dots, badges and timeline marks. */
const EVENT_COLORS: Record<string, string> = {
  person: '#F59E0B', face: '#F59E0B', loitering: '#F59E0B',
  vehicle: '#38BDF8', animal: '#34D399', 'camera offline': '#EF4444', 'storage problem': '#FB923C',
  motion: '#A78BFA', sound: '#A78BFA',
  doorbell: '#22C55E',
  'line crossing': '#FB7185', intrusion: '#FB7185', 'alarm input': '#EF4444', tamper: '#EF4444', 'video loss': '#EF4444',
};
export const eventColor = (type: string) => EVENT_COLORS[type?.toLowerCase()] || '#94A3B8';

// ---- buttons ------------------------------------------------------------------------------

type BtnProps = PressableProps & {
  label?: string;
  icon?: string;
  kind?: 'normal' | 'primary' | 'danger' | 'ghost' | 'glass';
  active?: boolean;
  small?: boolean;
  pill?: boolean;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
};

export function Btn({ label, icon, kind = 'normal', active, small, pill, style, textStyle, ...rest }: BtnProps) {
  const [focused, setFocused] = useState(false);
  const bg = active ? C.accentSoft
    : kind === 'primary' ? C.accent
      : kind === 'danger' ? '#3A1518'
        : kind === 'ghost' ? 'transparent'
          : kind === 'glass' ? C.glass : C.card;
  const border = active ? '#1F4766' : kind === 'normal' || kind === 'glass' ? C.line : kind === 'danger' ? '#7F1D1D' : 'transparent';
  const color = active ? C.accent : kind === 'primary' ? C.accentInk : kind === 'danger' ? '#FCA5A5' : C.text;
  return (
    <Pressable
      {...rest}
      onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
      onBlur={(e) => { setFocused(false); rest.onBlur?.(e); }}
      style={({ pressed }) => [
        styles.btn,
        small && styles.btnSmall,
        pill && { borderRadius: 999 },
        { backgroundColor: bg, borderColor: border, opacity: rest.disabled ? 0.4 : pressed ? 0.85 : 1 },
        (focused || (isTV && pressed)) && styles.focus,
        style,
      ]}
    >
      {icon ? <Text style={[styles.btnIcon, small && { fontSize: 14 * S }, { color }, !label && textStyle]}>{icon}</Text> : null}
      {label ? (
        <Text style={[styles.btnText, small && { fontSize: 13 * S }, { color }, icon ? { marginLeft: 7 } : null, textStyle]} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Square icon-only button (back, close, add…). */
export function IconBtn({ icon, label, kind = 'normal', size = 44, style, ...rest }: Omit<BtnProps, 'label'> & { label: string; size?: number }) {
  return (
    <Btn {...rest} kind={kind} icon={icon} accessibilityLabel={label}
      style={[{ width: size * S, height: size * S, paddingHorizontal: 0, paddingVertical: 0, borderRadius: 12 }, style]} />
  );
}

// ---- small display pieces -----------------------------------------------------------------

export function Badge({ label, tone = 'neutral', style }: { label: string; tone?: 'live' | 'offline' | 'neutral' | 'warn' | 'ok' | 'info'; style?: StyleProp<ViewStyle> }) {
  const t = {
    live: ['#DC2626', '#FFFFFF'], offline: ['#334155', '#E2E8F0'], neutral: ['rgba(0,0,0,0.6)', '#E6EDF5'],
    warn: ['#F59E0B', '#1F1400'], ok: ['#14532D', '#BBF7D0'], info: ['#1E3A8A', '#DBEAFE'],
  }[tone];
  return (
    <View style={[styles.badge, { backgroundColor: t[0] }, style]}>
      <Text style={[styles.badgeText, { color: t[1] }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

export const Dot = ({ color, size = 8 }: { color: string; size?: number }) => (
  <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
);

/** Rounded status pill such as “● Server connected”. */
export function StatusPill({ label, tone }: { label: string; tone: 'ok' | 'warn' | 'danger' | 'muted' }) {
  const t = { ok: ['#0F2A1C', '#4ADE80', C.ok], warn: ['#2A1E08', '#FCD34D', C.warn], danger: ['#2A1012', '#FCA5A5', C.danger], muted: [C.card, C.muted, C.faint] }[tone];
  return (
    <View style={[styles.pill, { backgroundColor: t[0] }]}>
      <Dot color={t[2]} />
      <Text style={{ color: t[1], fontSize: 12 * S, fontWeight: '600', marginLeft: 7 }} numberOfLines={1}>{label}</Text>
    </View>
  );
}

export function Card({ children, style, title, right }: { children?: React.ReactNode; style?: StyleProp<ViewStyle>; title?: string; right?: React.ReactNode }) {
  return (
    <View style={[styles.card, style]}>
      {title ? (
        <View style={[styles.rowNoWrap, { marginBottom: 10 }]}>
          <Text style={styles.cardTitle}>{title}</Text>
          {right ? <View style={{ marginLeft: 'auto' }}>{right}</View> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function StatTile({ label, value, sub, style }: { label: string; value: string | number; sub?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.stat, style]}>
      <Text style={{ color: C.muted, fontSize: 11 * S, fontWeight: '600' }}>{label}</Text>
      <Text style={styles.statValue}>
        {value}{sub ? <Text style={{ fontSize: 13 * S, color: C.muted, fontWeight: '500' }}>{` ${sub}`}</Text> : null}
      </Text>
    </View>
  );
}

/** Pick one of a few options, as a compact segmented control. */
export function Segmented<T extends string>({ value, options, onChange, style }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.segment, style]}>
      {options.map((o) => (
        <Btn key={o.value} small kind="ghost" label={o.label} onPress={() => onChange(o.value)}
          style={[{ borderRadius: 8, paddingHorizontal: 12 }, o.value === value && { backgroundColor: C.cardHi }]}
          textStyle={{ color: o.value === value ? C.text : C.muted }} />
      ))}
    </View>
  );
}

// ---- form fields --------------------------------------------------------------------------

export function Field({ label, hint, style, ...rest }: React.ComponentProps<typeof TextInput> & { label: string; hint?: string }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={[{ marginTop: 14 }, style as StyleProp<ViewStyle>]}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={C.faint}
        autoCapitalize="none"
        autoCorrect={false}
        {...rest}
        style={[styles.input, focused && { borderColor: C.accent }]}
        onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); rest.onBlur?.(e); }}
      />
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Choice<T extends string>({ label, value, options, onChange, hint }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; hint?: string;
}) {
  return (
    <View style={{ marginTop: 14 }}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        {options.map((o) => (
          <Btn key={o.value} small pill label={o.label} active={o.value === value} onPress={() => onChange(o.value)} style={{ marginRight: 8, marginBottom: 8 }} />
        ))}
      </View>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <View style={{ marginTop: 14 }}>
      <View style={styles.rowNoWrap}>
        <Switch value={value} onValueChange={onChange} trackColor={{ true: '#1F6F99', false: C.lineHi }} thumbColor={value ? C.accent : '#CBD5E1'} />
        <Text style={{ color: C.text, fontSize: 15 * S, marginLeft: 12, flex: 1 }} onPress={() => onChange(!value)}>{label}</Text>
      </View>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

// ---- page structure -----------------------------------------------------------------------

export function Header({ title, subtitle, onBack, children }: { title: string; subtitle?: string; onBack?: () => void; children?: React.ReactNode }) {
  return (
    <View style={styles.header}>
      {onBack ? <IconBtn icon="‹" label="Back" onPress={onBack} size={40} style={{ marginRight: 12 }} textStyle={{ fontSize: 22 }} /> : null}
      <View style={{ flexShrink: 1 }}>
        <Text style={styles.title} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      <View style={[styles.rowNoWrap, { marginLeft: 'auto', paddingLeft: 12 }]}>{children}</View>
    </View>
  );
}

export function Page({ children, scroll = true }: { children: React.ReactNode; scroll?: boolean }) {
  const pad = { paddingHorizontal: PAD_X, paddingBottom: 32 };
  return scroll
    ? <ScrollView style={{ flex: 1 }} contentContainerStyle={pad} keyboardShouldPersistTaps="handled">{children}</ScrollView>
    : <View style={[{ flex: 1 }, pad]}>{children}</View>;
}

export function Note({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' | 'danger' | 'ok' }) {
  const color = { muted: C.muted, warn: '#FCD34D', danger: '#FCA5A5', ok: '#86EFAC' }[tone];
  return <Text style={[styles.note, { color }]}>{children}</Text>;
}

export function Empty({ icon, title, text, action }: { icon: string; title: string; text?: string; action?: React.ReactNode }) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}><Text style={{ fontSize: 30 * S, color: C.accent }}>{icon}</Text></View>
      <Text style={{ color: C.text, fontSize: 20 * S, fontWeight: '700', marginTop: 16 }}>{title}</Text>
      {text ? <Text style={{ color: C.muted, fontSize: 14 * S, marginTop: 8, textAlign: 'center', maxWidth: 520, lineHeight: 20 * S }}>{text}</Text> : null}
      {action ? <View style={{ marginTop: 20 }}>{action}</View> : null}
    </View>
  );
}

// ---- navigation ---------------------------------------------------------------------------

export type TabName = 'grid' | 'events' | 'playback' | 'cameras' | 'settings';
export const TABS: { name: TabName; label: string; icon: string }[] = [
  { name: 'grid', label: 'Live', icon: '▦' },
  { name: 'events', label: 'Events', icon: '◉' },
  { name: 'playback', label: 'Playback', icon: '↺' },
  { name: 'cameras', label: 'Cameras', icon: '▣' },
  { name: 'settings', label: 'Settings', icon: '☰' },
];

function NavItem({ t, on, badge, onPress, vertical }: { t: (typeof TABS)[number]; on: boolean; badge?: number; onPress: () => void; vertical: boolean }) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      style={[vertical ? styles.railItem : styles.tabItem, on && vertical && { backgroundColor: C.accentSoft }, focused && styles.focus]}
    >
      <Text style={{ fontSize: 20 * S, color: on ? C.accent : C.muted }}>{t.icon}</Text>
      <Text style={{ fontSize: 10 * S, fontWeight: '600', marginTop: 3, color: on ? C.accent : C.muted }}>{t.label}</Text>
      {badge ? (
        <View style={styles.navBadge}><Text style={{ color: '#1F1400', fontSize: 10, fontWeight: '800' }}>{badge > 9 ? '9+' : badge}</Text></View>
      ) : null}
    </Pressable>
  );
}

/** Left rail on wide screens and TVs, bottom tab bar on phones. */
export function NavBar({ current, onSelect, vertical, badges = {} }: {
  current: TabName; onSelect: (t: TabName) => void; vertical: boolean; badges?: Partial<Record<TabName, number>>;
}) {
  return (
    <View style={vertical ? styles.rail : styles.tabBar}>
      {vertical ? (
        <View style={styles.logo}><Text style={{ color: C.accentInk, fontSize: 20 * S, fontWeight: '900' }}>⌂</Text></View>
      ) : null}
      {TABS.map((t) => <NavItem key={t.name} t={t} on={t.name === current} badge={badges[t.name]} onPress={() => onSelect(t.name)} vertical={vertical} />)}
    </View>
  );
}

// ---- formatting ---------------------------------------------------------------------------

export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const fmtDateTime = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export function fmtDay(d: Date) {
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const styles = StyleSheet.create({
  btn: {
    flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 10, minHeight: 44 * S, borderRadius: 10, borderWidth: 1,
    borderColor: 'transparent', alignItems: 'center', justifyContent: 'center',
  },
  btnSmall: { paddingHorizontal: 12, paddingVertical: 6, minHeight: 34 * S, borderRadius: 9 },
  btnText: { color: C.text, fontSize: 15 * S, fontWeight: '600' },
  btnIcon: { fontSize: 17 * S, fontWeight: '700' },
  focus: { borderColor: C.accent, borderWidth: 2, transform: [{ scale: isTV ? 1.06 : 1 }] },
  badge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3, alignSelf: 'flex-start' },
  badgeText: { fontSize: 11 * S, fontWeight: '700', letterSpacing: 0.3 },
  pill: { flexDirection: 'row', alignItems: 'center', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  label: { color: C.muted, fontSize: 13 * S, marginBottom: 6, fontWeight: '500' },
  hint: { color: C.muted, fontSize: 12 * S, marginTop: 6, lineHeight: 17 * S },
  input: {
    backgroundColor: C.panel, color: C.text, borderRadius: 10, borderWidth: 1, borderColor: C.lineHi,
    paddingHorizontal: 12, paddingVertical: isWeb ? 11 : 9, fontSize: 15 * S,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  rowNoWrap: { flexDirection: 'row', alignItems: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: isTV ? 48 : 16, paddingVertical: 12, minHeight: 68, borderBottomWidth: 1, borderBottomColor: C.line },
  title: { color: C.text, fontSize: 22 * S, fontWeight: '800', letterSpacing: -0.3 },
  subtitle: { color: C.muted, fontSize: 12 * S, marginTop: 2 },
  note: { fontSize: 13 * S, marginTop: 8, lineHeight: 18 * S },
  card: { backgroundColor: C.card, borderRadius: 14, padding: 16, marginTop: 14, borderWidth: 1, borderColor: C.line },
  cardTitle: { color: C.text, fontSize: 16 * S, fontWeight: '700' },
  h2: { color: C.text, fontSize: 16 * S, fontWeight: '700', marginTop: 20 },
  stat: { flex: 1, backgroundColor: C.card, borderRadius: 12, padding: 12, borderWidth: 1, borderColor: C.line },
  statValue: { color: C.text, fontSize: 26 * S, fontWeight: '800', marginTop: 2 },
  segment: { flexDirection: 'row', backgroundColor: C.card, borderRadius: 10, borderWidth: 1, borderColor: C.line, padding: 3, gap: 3 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  emptyIcon: { width: 72 * S, height: 72 * S, borderRadius: 20, backgroundColor: C.accentSoft, alignItems: 'center', justifyContent: 'center' },
  rail: { width: 80 * S, backgroundColor: C.panel, borderRightWidth: 1, borderRightColor: C.line, alignItems: 'center', paddingVertical: 16, gap: 6 },
  logo: { width: 42 * S, height: 42 * S, borderRadius: 12, backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  railItem: { width: 64 * S, height: 60 * S, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  tabBar: { flexDirection: 'row', backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line, paddingBottom: 4 },
  tabItem: { flex: 1, height: 60, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent', borderRadius: 12 },
  navBadge: { position: 'absolute', top: 6, right: 10, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: C.warn, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
});

/** Transparent gradient over video (no gradient library): stacked bands fading to clear. */
export function Scrim({ side, height, max = 0.7 }: { side: 'top' | 'bottom'; height: number; max?: number }) {
  const bands = 28; // enough steps that no stripes show on a big TV
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, height, [side]: 0 }}>
      {Array.from({ length: bands }, (_, i) => {
        const k = side === 'top' ? i : bands - 1 - i; // 0 = edge of the screen
        return <View key={i} style={{ flex: 1, backgroundColor: `rgba(0,0,0,${(max * (1 - k / bands) ** 1.6).toFixed(3)})` }} />;
      })}
    </View>
  );
}
