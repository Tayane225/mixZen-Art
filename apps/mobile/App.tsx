import { StatusBar } from 'expo-status-bar';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { generateSong, type GeneratedTrack } from './src/api.ts';
import {
  DEFAULT_LANGUAGE,
  DEFAULT_RHYTHM_SLUG,
  LANGUAGE_NAMES_RESOLVED,
  LANGUAGE_OPTIONS,
  RHYTHM_OPTIONS,
  rhythmName,
} from './src/catalogue.ts';
import { Field } from './src/components/Field.tsx';
import { OptionSheet, type Option } from './src/components/OptionSheet.tsx';
import { NextSteps } from './src/components/NextSteps.tsx';
import { TrackCard } from './src/components/TrackCard.tsx';
import { API_TARGET } from './src/config.ts';
import { boneFaint, boneSoft, color, fontData, radius } from './src/theme.ts';

/**
 * The core loop, on a phone.
 *
 * Pick a rhythm family, optionally say what it should sound like and what it
 * should sing, choose a vocal language, generate, play the result. Everything
 * else the studio does — measuring an uploaded groove, the marketplace, the
 * music video — is deliberately absent; see README.md. The one thing this app
 * refuses to drop is the provenance: it posts to the same /api/songs and says,
 * every time, whether the track came back from the live generator or from the
 * pre-generated library.
 */

type Tone = 'idle' | 'working' | 'error';

const IDLE_MESSAGE =
  'Nothing generated yet. Claude writes the score and the studio plays it, in a minute or two; it says which layer answered.';

export default function App() {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [lyrics, setLyrics] = useState('');
  const [language, setLanguage] = useState(DEFAULT_LANGUAGE);
  const [rhythm, setRhythm] = useState(DEFAULT_RHYTHM_SLUG);
  const [tone, setTone] = useState<Tone>('idle');
  const [track, setTrack] = useState<GeneratedTrack | null>(null);
  const [message, setMessage] = useState(IDLE_MESSAGE);

  const rhythmOptions = useMemo<readonly Option[]>(
    () =>
      RHYTHM_OPTIONS.map((entry) => ({
        key: entry.slug,
        label: entry.displayName,
        // The same sentence the caption hands the generator. Showing it is
        // showing the brief.
        detail: entry.description,
      })),
    [],
  );

  const languageOptions = useMemo<readonly Option[]>(
    () => LANGUAGE_OPTIONS.map((entry) => ({ key: entry.code, label: entry.name })),
    [],
  );

  async function generate(): Promise<void> {
    setTone('working');
    setTrack(null);
    setMessage('Asking Claude to compose in this rhythm, then playing its score. This usually takes a minute or two.');

    try {
      const result = await generateSong({ title, prompt, lyrics, language, rhythm });
      setTrack(result);
      setTone('idle');
      setMessage(
        result.provenance.layer === 'live'
          ? 'Done.'
          : 'The live generator did not answer, so this came from the library.',
      );
    } catch (cause) {
      setTone('error');
      setMessage(
        cause instanceof Error
          ? `${cause.message} Nothing was charged and nothing was saved.`
          : 'Generation failed.',
      );
    }
  }

  const working = tone === 'working';

  return (
    <View style={styles.root}>
      <StatusBar style="light" />

      <KeyboardAvoidingView
        style={styles.root}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.page}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.masthead}>
            <Text style={styles.wordmark}>
              mixZen<Text style={styles.wordmarkDot}>.</Text>Art
            </Text>
            <Text style={styles.data}>Mobile</Text>
          </View>

          <Text style={styles.h1}>Music that keeps the world’s time.</Text>

          <Text style={styles.lede}>
            Pick one of the {RHYTHM_OPTIONS.length} rhythm families, say what it should sound like,
            and the studio writes a caption from that rhythm and generates a song that follows it.
            Then make a music video of it, or publish it to the market. Measuring your own recording
            is on the web studio.
          </Text>

          <Target />

          <View style={styles.form}>
            <Field label="Title" value={title} onChangeText={setTitle} placeholder="Nightfall in Yaoundé" />

            <Field
              label="Mood and instruments"
              value={prompt}
              onChangeText={setPrompt}
              placeholder="warm, unhurried, log drum and rhodes"
            />

            <OptionSheet label="Rhythm" value={rhythm} options={rhythmOptions} onChange={setRhythm} />

            <OptionSheet
              label="Sung in"
              value={language}
              options={languageOptions}
              onChange={setLanguage}
              searchable
            />

            {LANGUAGE_NAMES_RESOLVED ? null : (
              <Text style={styles.hint}>
                This device’s JavaScript engine has no language-name data, so the list above shows
                codes rather than names. The codes are the ones the generator accepts.
              </Text>
            )}

            <Field
              label="Lyrics — leave empty and they’ll be written for you"
              value={lyrics}
              onChangeText={setLyrics}
              placeholder={'[Verse]\nyour words here'}
              multiline
            />

            <Text style={styles.drive}>
              Nothing is measured on this app, so the menu drives generation: the caption carries{' '}
              <Text style={styles.driveStrong}>{rhythmName(rhythm)}</Text>’s typical tempo and meter
              rather than a reading of any recording.
            </Text>

            <Pressable
              accessibilityRole="button"
              onPress={() => void generate()}
              disabled={working}
              style={({ pressed }) => [
                styles.generate,
                working && styles.generateWorking,
                pressed && styles.generatePressed,
              ]}
            >
              {working ? <ActivityIndicator color={color.indigo950} size="small" /> : null}
              <Text style={styles.generateText}>
                {working ? 'Generating…' : 'Generate the song'}
              </Text>
            </Pressable>
          </View>

          <View
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={[
              styles.status,
              tone === 'working' && styles.statusWorking,
              tone === 'error' && styles.statusError,
            ]}
          >
            <Text style={styles.statusText}>{message}</Text>
          </View>

          {/* Keyed on the audio so a newly generated track gets a fresh player
              rather than the last one's still holding the previous file. */}
          {track === null ? null : <TrackCard key={track.audioUrl} track={track} />}
          {track === null ? null : (
            <NextSteps key={`next:${track.songId ?? track.audioUrl}`} track={track} title={title} />
          )}

          <Text style={styles.foot}>Rhythm analysis runs on the studio machine, not here.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

/**
 * Which machine this app is pointed at.
 *
 * Always visible, because on a phone there is nothing else to look at when a
 * request fails — no address bar, no network tab. Most of what can go wrong
 * here is this one line being wrong.
 */
function Target() {
  return (
    <View style={styles.target}>
      <Text style={styles.data}>Studio</Text>
      <Text style={styles.targetUrl}>{API_TARGET.baseUrl}</Text>

      {API_TARGET.loopback ? (
        <Text style={styles.targetWarn}>
          That is this device’s own address, so nothing will answer. Set MIXZEN_API_URL to the
          laptop’s address on this network — see apps/mobile/README.md — and restart the dev server.
        </Text>
      ) : API_TARGET.fromEnv ? null : (
        <Text style={styles.hint}>
          The built-in default. MIXZEN_API_URL is not set, which is fine for the browser and the
          simulators and will not work from a phone.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.indigo950 },

  page: {
    paddingHorizontal: 22,
    paddingTop: Platform.select({
      ios: 62,
      android: (RNStatusBar.currentHeight ?? 24) + 20,
      default: 40,
    }),
    paddingBottom: 64,
    // The studio is a two-column hero on a wide screen; on a phone it is one
    // column, and on the web target this keeps the line length readable rather
    // than letting it run the width of a laptop.
    maxWidth: 640,
    width: '100%',
    alignSelf: 'center',
  },

  masthead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 34,
  },

  wordmark: { color: color.bone, fontSize: 17, fontWeight: '800', letterSpacing: 0.2 },

  wordmarkDot: { color: color.brass },

  data: {
    fontFamily: fontData,
    fontSize: 11,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: color.boneDim,
  },

  h1: { color: color.bone, fontSize: 38, fontWeight: '800', letterSpacing: -0.8, lineHeight: 41 },

  lede: { color: boneSoft, fontSize: 15.5, lineHeight: 24, marginTop: 16 },

  target: {
    marginTop: 24,
    padding: 13,
    gap: 5,
    borderWidth: 1,
    borderColor: color.indigo800,
    borderRadius: radius,
    backgroundColor: color.indigo900,
  },

  targetUrl: { fontFamily: fontData, fontSize: 13, color: color.bone },

  targetWarn: { color: color.danger, fontSize: 13, lineHeight: 19, marginTop: 2 },

  hint: { color: color.boneDim, fontSize: 13, lineHeight: 19 },

  form: { marginTop: 28, gap: 16 },

  drive: { color: boneFaint, fontSize: 13.5, lineHeight: 20 },

  driveStrong: { color: color.bone, fontWeight: '600' },

  generate: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
    marginTop: 6,
    backgroundColor: color.brass,
    borderRadius: radius,
    paddingVertical: 15,
  },

  generateWorking: { backgroundColor: color.brassDim },

  generatePressed: { backgroundColor: color.brassDim },

  generateText: { color: color.indigo950, fontSize: 15, fontWeight: '700', letterSpacing: 0.2 },

  status: {
    marginTop: 18,
    borderLeftWidth: 2,
    borderLeftColor: color.indigo700,
    paddingLeft: 13,
    paddingVertical: 2,
  },

  statusWorking: { borderLeftColor: color.brass },

  statusError: { borderLeftColor: color.danger },

  statusText: { color: boneSoft, fontSize: 14, lineHeight: 21 },

  foot: {
    marginTop: 40,
    fontFamily: fontData,
    fontSize: 11,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: color.boneDim,
  },
});
