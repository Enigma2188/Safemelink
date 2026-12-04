import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { NETWORK_CATEGORIES, type NetworkFeedReport } from '@/services/NetworkModels';
import { NETWORK_PILOT } from '@/services/NetworkPilotConfig';
import { DEFAULT_NETWORK_FILTERS, NETWORK_DISTANCE_BANDS, filterNetworkReports, networkDistanceActivity, type NetworkFilters } from '@/services/NetworkTerritory';

type Props = { reports: NetworkFeedReport[]; radiusLabel: string; radiusMeters: number; loading: boolean; renderReport: (report: NetworkFeedReport) => ReactNode };
export function NetworkExplorer({ reports, radiusLabel, radiusMeters, loading, renderReport }: Props) {
  const [filters, setFilters] = useState(DEFAULT_NETWORK_FILTERS);
  const [view, setView] = useState<'territory' | 'feed'>('feed');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [nearestFirst, setNearestFirst] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { setNow(Date.now()); }, [reports]);
  useEffect(() => {
    const expiry = Math.min(...reports.filter(r => r.status === 'ACTIVE').map(r => Date.parse(r.expiresAt)).filter(t => Number.isFinite(t) && t > now));
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(expiry - Date.now() + 1, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [reports, now]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', state => { if (state === 'active') setNow(Date.now()); });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    setFilters(current => {
      const band = NETWORK_DISTANCE_BANDS.find(item => item.id === current.band);
      return band && band.minimum > radiusMeters ? { ...current, band: null } : current;
    });
  }, [radiusMeters]);
  const filtered = useMemo(() => filterNetworkReports(reports, filters, now), [reports, filters, now]);
  const ordered = useMemo(() => {
    if (!nearestFirst) return filtered;
    const distance = (report: NetworkFeedReport) => Number.isFinite(report.distanceBucketMeters) && report.distanceBucketMeters >= 0
      ? report.distanceBucketMeters : Infinity;
    return [...filtered].sort((a, b) => distance(a) - distance(b));
  }, [filtered, nearestFirst]);
  const rings = useMemo(() => networkDistanceActivity(filterNetworkReports(reports, { ...filters, band: null }, now)), [reports, filters, now]);
  const change = <K extends keyof NetworkFilters>(key: K, value: NetworkFilters[K]) => setFilters(old => ({ ...old, [key]: value }));
  return <View style={s.root}>
    <View style={s.switcher}>
      <Chip icon="albums-outline" label="Segnalazioni" selected={view === 'feed'} onPress={() => setView('feed')} />
      <Chip icon="compass-outline" label="Territorio" selected={view === 'territory'} onPress={() => setView('territory')} />
    </View>
    <View style={s.search}><Ionicons accessible={false} name="search" size={22} color="#A9E4FF" />
      <TextInput accessibilityLabel="Cerca nelle segnalazioni caricate" placeholder="Cerca nelle segnalazioni…" placeholderTextColor="#B6CDEB"
        value={filters.query} onChangeText={query => change('query', query)} style={s.input} maxLength={100} />
      {filters.query.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="Cancella ricerca" style={s.clear}
        onPress={() => change('query', '')}><Ionicons name="close-circle" color="#B6CDEB" size={22} /></Pressable>}
    </View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: filtersOpen }}
      onPress={() => setFiltersOpen(open => !open)} style={s.filterBar}>
      <Ionicons accessible={false} name="options-outline" size={20} color="#9DE8F4" />
      <Text style={s.filterLabel}>{filters.category !== DEFAULT_NETWORK_FILTERS.category || filters.days !== DEFAULT_NETWORK_FILTERS.days || filters.status !== DEFAULT_NETWORK_FILTERS.status ? 'Filtri attivi' : 'Filtri'}</Text>
      <Ionicons accessible={false} name={filtersOpen ? 'chevron-up' : 'chevron-down'} size={18} color="#9DE8F4" />
    </Pressable>
    {filtersOpen && <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>
        {[{ value: 'all', label: 'Tutte' }, ...NETWORK_CATEGORIES].map(item => <Chip key={item.value} label={item.label}
          selected={filters.category === item.value} onPress={() => change('category', item.value)} />)}
      </ScrollView>
      <View style={s.chips}>{NETWORK_PILOT.periods.map(days => <Chip key={days} label={days ? `${days} giorni` : 'Tutto il disponibile'}
        selected={filters.days === days} onPress={() => change('days', days)} />)}</View>
      <View style={s.chips}>{([{ value: 'all', label: 'Tutti gli stati' }, { value: 'ACTIVE', label: 'Presenti' }, { value: 'RESOLVED', label: 'Concluse' }] as const)
        .map(item => <Chip key={item.value} label={item.label} selected={filters.status === item.value} onPress={() => change('status', item.value)} />)}</View>
    </>}
    {view === 'territory' ? <>
      <View style={s.panel}>
        <Text style={s.title}>Attività per distanza</Text>
        <Text style={s.body}>Fasce approssimative, non quartieri. Solo segnalazioni caricate nel periodo e nei filtri selezionati.</Text>
        {rings.map(ring => <Pressable key={ring.id} accessibilityRole="button" disabled={ring.minimum > radiusMeters} accessibilityState={{ selected: filters.band === ring.id, disabled: ring.minimum > radiusMeters }}
          accessibilityLabel={`${ring.label}: ${ring.count === null ? 'dati insufficienti' : `${ring.count} segnalazioni`}. ${ring.activity.label}`}
          style={[s.ring, filters.band === ring.id && s.ringSelected]} onPress={() => change('band', filters.band === ring.id ? null : ring.id)}>
          <Text style={[s.symbol, { color: ring.activity.color }]}>{ring.activity.symbol}</Text>
          <View style={s.ringText}><Text style={s.body}>{ring.label}</Text><Text style={[s.hint, { color: ring.activity.color }]}>{ring.minimum > radiusMeters ? 'Fuori dal raggio caricato' : ring.activity.label}</Text></View>
          <Text style={s.count}>{ring.count ?? '—'}</Text><Ionicons accessible={false} name="chevron-forward" size={18} color="#A9E4FF" />
        </Pressable>)}
        <Text style={s.hint}>Legenda: verde {NETWORK_PILOT.minimumAggregateCount}–{NETWORK_PILOT.lowActivityMaximum}, giallo {NETWORK_PILOT.lowActivityMaximum + 1}–{NETWORK_PILOT.mediumActivityMaximum}, rosso da {NETWORK_PILOT.mediumActivityMaximum + 1} segnalazioni. Sotto {NETWORK_PILOT.minimumAggregateCount}: nessun indicatore.</Text>
        <Text style={s.hint}>I colori non misurano pericolo o sicurezza. Poche segnalazioni possono significare poca partecipazione.</Text>
      </View>
    </> : null}
    {filters.band ? <Chip label="Rimuovi filtro distanza" selected onPress={() => change('band', null)} /> : null}
    {loading && !reports.length
      ? <Text accessibilityLiveRegion="polite" style={s.title}>Caricamento segnalazioni…</Text>
      : <Text accessibilityRole="header" style={s.title}>{filters.status === 'RESOLVED' ? 'Cronologia disponibile' : 'Segnalazioni disponibili'} · {filtered.length}</Text>}
    <View style={s.orderRow}>
      <Text style={s.hint}>Entro {radiusLabel}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={nearestFirst ? 'Ordina dalla più recente' : 'Ordina per distanza approssimativa'}
        onPress={() => setNearestFirst(value => !value)} style={({ pressed }) => [s.orderButton, pressed && s.pressed]}>
        <Ionicons accessible={false} name="swap-vertical" size={16} color="#A1F1E5" />
        <Text style={s.orderLabel}>{nearestFirst ? 'Più vicine' : 'Più recenti'}</Text>
      </Pressable>
    </View>
    {!loading && !filtered.length ? <View style={s.panel}><Text style={s.body}>Nessuna segnalazione disponibile con questi filtri.</Text>
      <Text style={s.hint}>Non significa che la zona sia sicura. Prova un altro periodo o carica altre segnalazioni.</Text>
      <Chip label="AZZERA FILTRI" selected onPress={() => setFilters(DEFAULT_NETWORK_FILTERS)} /></View> : null}
    {ordered.map(renderReport)}
  </View>;
}
function Chip({ label, icon, selected, onPress }: { icon?: keyof typeof Ionicons.glyphMap; label: string; selected: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={({ pressed }) => [s.chip, !!icon && s.segment, selected && s.chipSelected, pressed && s.pressed]}>
    {icon && <Ionicons accessible={false} name={icon} color={selected ? '#08213E' : '#A9E4FF'} size={18} />}
    <Text style={[s.chipText, selected && s.chipSelectedText]}>{label}</Text></Pressable>;
}
const s = StyleSheet.create({
  root: { gap: 12 }, search: { borderColor: '#69D5FF', borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#102E56' },
  input: { flex: 1, minHeight: 52, color: '#F5FAFF', fontSize: 16, paddingVertical: 12 },
  title: { color: '#F5FAFF', fontSize: 20, fontWeight: '800', flexShrink: 1 }, body: { color: '#F5FAFF', fontSize: 16, lineHeight: 23 }, hint: { color: '#BDD2EE', fontSize: 13, lineHeight: 19 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, switcher: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  segment: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 13 },
  clear: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  orderRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' },
  orderButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 7, borderRadius: 12, backgroundColor: '#143842' },
  orderLabel: { color: '#B9F5EC', fontSize: 13, fontWeight: '700' },
  pressed: { opacity: 0.75 },
  filterBar: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 8 },
  filterLabel: { color: '#C6F2F9', fontWeight: '700' },
  chip: { borderWidth: 1, borderColor: '#5CABDB', borderRadius: 24, paddingVertical: 11, paddingHorizontal: 15, minHeight: 46, justifyContent: 'center', backgroundColor: '#102E56' },
  chipSelected: { backgroundColor: '#8ADFFF', borderColor: '#B7F0FF' }, chipText: { color: '#F5FAFF', fontSize: 14, fontWeight: '700' }, chipSelectedText: { color: '#08213E' },
  panel: { backgroundColor: '#0C274A', borderColor: '#346A99', borderWidth: 1, borderRadius: 20, padding: 17, gap: 12 },
  ring: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 66, padding: 10, borderWidth: 1, borderColor: '#346A99', borderRadius: 15 },
  ringSelected: { borderColor: '#8ADFFF', backgroundColor: '#163C66' }, ringText: { flex: 1 }, symbol: { fontSize: 24 }, count: { color: '#FFF', fontSize: 24, fontWeight: '800' },
});
