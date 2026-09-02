import { StyleSheet, Text, TextInput, View } from 'react-native';

import { color, fontData, radius } from '../theme.ts';

/** A labelled text input, matching the studio's `.field` block. */
export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  multiline = false,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={[styles.input, multiline && styles.inputMultiline]}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={color.boneDim}
        multiline={multiline}
        // Lyrics arrive as verses with their own capitalisation; a title does
        // not want the keyboard capitalising every word either.
        autoCapitalize="none"
        autoCorrect={!multiline}
        textAlignVertical={multiline ? 'top' : 'center'}
      />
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

  input: {
    backgroundColor: color.indigo900,
    borderWidth: 1,
    borderColor: color.indigo700,
    borderRadius: radius,
    paddingHorizontal: 13,
    paddingVertical: 12,
    color: color.bone,
    fontSize: 16,
  },

  inputMultiline: { minHeight: 104, lineHeight: 22 },
});
