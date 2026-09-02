import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { GeneratedTrack } from '../api.ts';
import { boneFaint, boneSoft, color, fontData, radius } from '../theme.ts';

/**
 * The finished track, and where it came from.
 *
 * The provenance line is not a disclaimer bolted on afterwards — it is the
 * point. A demonstration that quietly serves a pre-generated track has stopped
 * demonstrating anything. This says which layer answered, in plain words, every
 * time, exactly as apps/web/components/TrackResult.tsx does.
 */

/**
 * "1 September", written out rather than handed to Intl.DateTimeFormat.
 *
 * The web app formats in the page's own language so the server and the client
 * cannot disagree. The reason here is different: this string has to come out
 * the same on a browser and on whatever JS engine the phone runs, and Hermes
 * ships without ICU data on some builds. A twelve-entry table cannot be missing
 * at runtime.
 */
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

function formatDate(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return 'an unknown date';
  const month = MONTHS[when.getMonth()];
  return month === undefined ? 'an unknown date' : `${when.getDate()} ${month}`;
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function TrackCard({ track }: { track: GeneratedTrack }) {
  const player = useAudioPlayer(track.audioUrl);
  const status = useAudioPlayerStatus(player);
  const [captionOpen, setCaptionOpen] = useState(false);

  const live = track.provenance.layer === 'live';

  // The player's own reading once it has one. track.durationSec is the length
  // that was ASKED for, and a cached track is whatever length it already was.
  const duration = status.isLoaded && status.duration > 0 ? status.duration : track.durationSec;
  const elapsed = Math.min(status.currentTime, duration);
  const played = duration > 0 ? Math.min(1, Math.max(0, elapsed / duration)) : 0;

  function toggle(): void {
    if (status.playing) {
      player.pause();
      return;
    }
    // Pressing play on a finished track should replay it rather than do nothing.
    if (status.didJustFinish || (duration > 0 && elapsed >= duration - 0.25)) {
      void player.seekTo(0);
    }
    player.play();
  }

  return (
    <View style={[styles.card, live ? styles.cardLive : styles.cardCache]}>
      <Text style={[styles.badge, live ? styles.badgeLive : styles.badgeCache]}>
        {live ? 'Generated now' : 'From the library'}
      </Text>

      <Text style={styles.origin}>
        {live ? (
          <>
            Made just now by {track.provenance.model ?? track.provenance.backend}
            {track.provenance.seed === undefined ? null : (
              <Text style={styles.data}> · seed {track.provenance.seed}</Text>
            )}
          </>
        ) : (
          <>
            Generated on {formatDate(track.provenance.generatedAt)}, not just now — the live
            generator did not answer in time, so this is a track made earlier from the same caption.
          </>
        )}
      </Text>

      <View style={styles.player}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={status.playing ? 'Pause' : 'Play'}
          onPress={toggle}
          disabled={!status.isLoaded}
          style={({ pressed }) => [
            styles.transport,
            !status.isLoaded && styles.transportDisabled,
            pressed && styles.transportPressed,
          ]}
        >
          <Text style={styles.transportGlyph}>{status.playing ? '❚❚' : '▶'}</Text>
        </Pressable>

        <View style={styles.track}>
          <View style={styles.rail}>
            <View style={[styles.railFill, { width: `${played * 100}%` }]} />
          </View>
          <Text style={styles.data}>
            {status.isLoaded ? `${clock(elapsed)} / ${clock(duration)}` : 'loading audio…'}
          </Text>
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: captionOpen }}
        onPress={() => setCaptionOpen((open) => !open)}
        hitSlop={8}
        style={styles.disclosure}
      >
        <Text style={styles.disclosureText}>
          {captionOpen ? '▾' : '▸'} What the model was told
        </Text>
      </Pressable>

      {captionOpen ? <Text style={styles.caption}>{track.provenance.caption}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 22,
    borderWidth: 1,
    borderRadius: radius,
    padding: 16,
    gap: 10,
    backgroundColor: color.indigo900,
  },

  cardLive: { borderColor: color.indigo800 },

  // The one place a cached result differs at a glance, matching the web app's
  // `.result[data-layer='cache']` treatment.
  cardCache: { borderColor: color.brassDim },

  badge: {
    fontFamily: fontData,
    fontSize: 11,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },

  badgeLive: { color: color.teal },

  badgeCache: { color: color.brass },

  origin: { color: boneSoft, fontSize: 14, lineHeight: 21 },

  data: {
    fontFamily: fontData,
    fontSize: 11,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: color.boneDim,
  },

  player: { flexDirection: 'row', alignItems: 'center', gap: 13, marginTop: 4 },

  transport: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.brass,
  },

  transportDisabled: { backgroundColor: color.brassDim, opacity: 0.55 },

  transportPressed: { backgroundColor: color.brassDim },

  transportGlyph: { color: color.indigo950, fontSize: 15, fontWeight: '700' },

  track: { flex: 1, gap: 7 },

  rail: {
    height: 3,
    backgroundColor: color.indigo700,
    borderRadius: radius,
    overflow: 'hidden',
  },

  railFill: { height: 3, backgroundColor: color.teal },

  disclosure: { marginTop: 4 },

  disclosureText: { color: color.boneDim, fontSize: 13 },

  caption: {
    fontFamily: fontData,
    fontSize: 12,
    lineHeight: 19,
    color: boneFaint,
    backgroundColor: color.indigo950,
    borderRadius: radius,
    padding: 11,
  },
});
