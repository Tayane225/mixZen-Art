import { useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
} from 'react-native';

import { boneFaint, boneSoft, color, fontData, radius } from '../theme.ts';

/**
 * The stand-in for a <select>, which React Native does not have.
 *
 * A full-screen list rather than a wheel or a dropdown, because the two menus
 * this app needs are twenty rhythms — each worth a sentence describing the
 * sound — and fifty languages, and neither reads well in a control eight rows
 * tall. The rhythm descriptions are the same text the caption sends to the
 * generator, so showing them is showing the brief, not decoration.
 */

export interface Option {
  key: string;
  label: string;
  /** One line under the label. The rhythm menu uses it; the language menu does not. */
  detail?: string;
}

export function OptionSheet({
  label,
  value,
  options,
  onChange,
  /** Set for lists too long to scan. Matches the label and the key alike. */
  searchable = false,
}: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (key: string) => void;
  searchable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = options.find((option) => option.key === value) ?? null;

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(needle) || option.key.toLowerCase().includes(needle),
    );
  }, [options, query]);

  function choose(key: string): void {
    onChange(key);
    setOpen(false);
    setQuery('');
  }

  function renderOption({ item }: ListRenderItemInfo<Option>) {
    const active = item.key === value;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={() => choose(item.key)}
        style={({ pressed }) => [
          styles.option,
          active && styles.optionActive,
          pressed && styles.optionPressed,
        ]}
      >
        <Text style={[styles.optionLabel, active && styles.optionLabelActive]}>{item.label}</Text>
        {item.detail === undefined ? null : <Text style={styles.optionDetail}>{item.detail}</Text>}
      </Pressable>
    );
  }

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${selected?.label ?? 'none chosen'}`}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.control, pressed && styles.controlPressed]}
      >
        <Text style={styles.controlText} numberOfLines={1}>
          {selected?.label ?? 'Choose'}
        </Text>
        <Text style={styles.chevron}>▾</Text>
      </Pressable>

      <Modal
        visible={open}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.sheet}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>{label}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setOpen(false)}
              hitSlop={12}
              style={({ pressed }) => [styles.close, pressed && styles.controlPressed]}
            >
              <Text style={styles.closeText}>Close</Text>
            </Pressable>
          </View>

          {searchable ? (
            <TextInput
              style={styles.search}
              value={query}
              onChangeText={setQuery}
              placeholder="Search"
              placeholderTextColor={color.boneDim}
              autoCapitalize="none"
              autoCorrect={false}
            />
          ) : null}

          <FlatList
            data={shown}
            keyExtractor={(option) => option.key}
            renderItem={renderOption}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.list}
            ListEmptyComponent={<Text style={styles.empty}>Nothing matches “{query}”.</Text>}
          />
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 7 },

  label: {
    fontFamily: fontData,
    fontSize: 11,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: color.boneDim,
  },

  control: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: color.indigo900,
    borderWidth: 1,
    borderColor: color.indigo700,
    borderRadius: radius,
    paddingHorizontal: 13,
    paddingVertical: 12,
  },

  controlPressed: { borderColor: color.brass },

  controlText: { color: color.bone, fontSize: 16, flexShrink: 1 },

  chevron: { color: color.boneDim, fontSize: 13 },

  sheet: { flex: 1, backgroundColor: color.indigo950, paddingTop: 52 },

  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 14,
  },

  sheetTitle: {
    fontFamily: fontData,
    fontSize: 11,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: color.boneDim,
  },

  close: { paddingHorizontal: 4, paddingVertical: 2 },

  closeText: { color: color.brass, fontSize: 15 },

  search: {
    marginHorizontal: 20,
    marginBottom: 12,
    backgroundColor: color.indigo900,
    borderWidth: 1,
    borderColor: color.indigo700,
    borderRadius: radius,
    paddingHorizontal: 13,
    paddingVertical: 10,
    color: color.bone,
    fontSize: 16,
  },

  list: { paddingHorizontal: 20, paddingBottom: 40 },

  option: {
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: color.indigo800,
    gap: 3,
  },

  optionActive: { borderBottomColor: color.brassDim },

  optionPressed: { backgroundColor: color.indigo900 },

  optionLabel: { color: boneSoft, fontSize: 17 },

  optionLabelActive: { color: color.brass, fontWeight: '600' },

  optionDetail: { color: boneFaint, fontSize: 13, lineHeight: 18 },

  empty: { color: color.boneDim, fontSize: 15, paddingTop: 18 },
});
