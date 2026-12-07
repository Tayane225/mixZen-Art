import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, Share, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import type { GeneratedTrack } from '../api.ts';
import {
  cancelVideo,
  estimateVideo,
  publishSong,
  startVideo,
  videoJob,
  type Estimate,
  type Listing,
  type VideoJob,
  type VideoOptions,
} from '../studio.ts';
import { boneSoft, color, fontData, radius } from '../theme.ts';

/**
 * What to do with a finished song on the phone: make a music video of it, or
 * publish it to the marketplace. Both run through the studio's own routes -
 * the estimate, the cost confirmation, the job and the listing rules are the
 * server's, exactly as on the web.
 *
 * The finished video opens in the phone's own player (and can be shared) from
 * its signed link, rather than in an embedded player: that needs no extra
 * native module, which this app would otherwise ship untested on hardware.
 */

const STATUS: Readonly<Record<string, string>> = {
  queued: 'Waiting to start',
  preparing: 'Cutting the song into segments',
  generating: 'Generating',
  assembling: 'Assembling onto the original song',
  completed: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function key(): string {
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function Button({ label, onPress, disabled, quiet }: { label: string; onPress: () => void; disabled?: boolean; quiet?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        quiet ? styles.quiet : styles.button,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={quiet ? styles.quietText : styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export function NextSteps({ track, title }: { track: GeneratedTrack; title: string }) {
  const songId = track.songId ?? null;
  const [ai, setAi] = useState(true);
  const [prompt, setPrompt] = useState('');
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [job, setJob] = useState<VideoJob | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [videoOpen, setVideoOpen] = useState(false);
  const idempotency = useRef(key());

  const [publishOpen, setPublishOpen] = useState(false);
  const [listingTitle, setListingTitle] = useState(title);
  const [seller, setSeller] = useState('');
  const [description, setDescription] = useState('');
  const [rights, setRights] = useState(false);
  const [attach, setAttach] = useState(true);
  const [listing, setListing] = useState<{ listing: Listing; already: boolean } | null>(null);
  const [publishNote, setPublishNote] = useState<string | null>(null);

  const options: VideoOptions = {
    provider: ai ? 'claude' : 'procedural',
    style: 'cinematic',
    prompt,
    model: 'ltx-2-5-fast',
    resolution: '720p',
  };

  useEffect(() => {
    if (!videoOpen || songId === null || job !== null) return;
    let live = true;
    estimateVideo(songId, options)
      .then((next) => {
        if (!live) return;
        setEstimate(next);
        setNote(ai && !next.available ? next.unavailableReason : null);
      })
      .catch((cause: unknown) => live && setNote(cause instanceof Error ? cause.message : 'No estimate.'));
    return () => {
      live = false;
    };
    // Re-estimate when the kind of video changes. The prompt shapes the visual
    // brief, not the price or the cuts, so typing it does not ask the studio
    // again on every keystroke. `options` is rebuilt every render from these
    // values, so it is not a dependency.
  }, [videoOpen, songId, ai, job]);

  useEffect(() => {
    if (job === null || ['completed', 'failed', 'cancelled'].includes(job.status)) return;
    const timer = setInterval(() => {
      videoJob(job.id).then(setJob).catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [job]);

  if (songId === null) return null;

  async function start(): Promise<void> {
    if (songId === null || estimate === null) return;
    try {
      setNote('Starting…');
      const next = await startVideo(songId, options, idempotency.current, estimate.costUsd);
      setJob(next);
      setConfirming(false);
      setNote(null);
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : 'The video could not be started.');
    }
  }

  async function publish(): Promise<void> {
    if (songId === null) return;
    try {
      setPublishNote('Publishing…');
      const done = await publishSong({
        songId,
        title: listingTitle.trim(),
        seller: seller.trim(),
        description: description.trim(),
        videoJobId: attach && job?.status === 'completed' ? job.id : null,
        rightsConfirmed: rights,
      });
      setListing(done);
      setPublishNote(null);
    } catch (cause) {
      setPublishNote(cause instanceof Error ? cause.message : 'Publishing failed.');
    }
  }

  const cost = estimate === null ? null : `$${estimate.costUsd.toFixed(2)}`;

  return (
    <View style={styles.wrap}>
      {!videoOpen ? (
        <Button label="Create Music Video" onPress={() => setVideoOpen(true)} />
      ) : (
        <View style={styles.panel}>
          <Text style={styles.h3}>Create Music Video</Text>

          {job === null ? (
            <>
              <View style={styles.row}>
                <Switch value={ai} onValueChange={setAi} />
                <Text style={styles.body}>
                  {ai
                    ? 'Designed by Claude — paid per use; Claude draws the scenes'
                    : 'Procedural (ffmpeg on the studio) — free, no AI'}
                </Text>
              </View>
              <TextInput
                style={styles.input}
                value={prompt}
                onChangeText={setPrompt}
                placeholder="Visual prompt (optional)"
                placeholderTextColor={color.boneDim}
                maxLength={1200}
              />
              {estimate !== null ? (
                <Text style={styles.body}>
                  {ai
                    ? `Up to ${cost}: ${estimate.planBasis}. Billed per token Claude uses, usually much less.`
                    : 'Free: rendered on the studio machine.'}
                </Text>
              ) : null}
              {estimate?.styleNote ? <Text style={styles.hint}>{estimate.styleNote}</Text> : null}
              {confirming ? (
                <>
                  <Text style={styles.body}>
                    Have Claude design this video, for at most {cost}? Once Claude has started
                    drawing, that request is billed even if you cancel.
                  </Text>
                  <View style={styles.row}>
                    <Button label="Confirm and start" onPress={() => void start()} />
                    <Button label="Back" quiet onPress={() => setConfirming(false)} />
                  </View>
                </>
              ) : (
                <Button
                  label={ai ? 'Review the cost' : 'Render the video'}
                  disabled={estimate === null || (ai && !estimate.available)}
                  onPress={() => (ai ? setConfirming(true) : void start())}
                />
              )}
            </>
          ) : (
            <>
              <Text style={styles.body}>
                {STATUS[job.status] ?? job.status}
                {job.segmentCount > 1 ? ` — ${job.completedSegments} of ${job.segmentCount} segments` : ''}
              </Text>
              <View style={styles.bar}>
                <View style={[styles.barFill, { width: `${Math.round(job.progress * 100)}%` }]} />
              </View>
              <Text style={styles.hint}>{job.provenanceLabel}</Text>
              {job.error ? <Text style={styles.error}>{job.error}</Text> : null}
              {job.status === 'completed' && job.videoUrl ? (
                <View style={styles.row}>
                  <Button label="Play" onPress={() => void Linking.openURL(job.videoUrl ?? '')} />
                  <Button
                    label="Share"
                    quiet
                    onPress={() => void Share.share({ message: job.videoUrl ?? '', url: job.videoUrl ?? '' })}
                  />
                  <Button label="Download" quiet onPress={() => void Linking.openURL(job.downloadUrl ?? '')} />
                </View>
              ) : null}
              {['queued', 'preparing', 'generating', 'assembling'].includes(job.status) ? (
                <Button
                  label={job.cancelRequested ? 'Cancelling…' : 'Cancel'}
                  quiet
                  disabled={job.cancelRequested}
                  onPress={() => void cancelVideo(job.id).then(setJob).catch(() => undefined)}
                />
              ) : (
                <Button
                  label="Make another version"
                  quiet
                  onPress={() => {
                    idempotency.current = key();
                    setJob(null);
                  }}
                />
              )}
            </>
          )}
          {note !== null ? <Text style={styles.hint}>{note}</Text> : null}
        </View>
      )}

      {listing !== null ? (
        <View style={styles.panel}>
          <Text style={styles.h3}>{listing.already ? 'Already in the market' : 'Published'}</Text>
          <Text style={styles.body}>“{listing.listing.title}”</Text>
          <Button label="Open the listing" quiet onPress={() => void Linking.openURL(listing.listing.pageUrl)} />
        </View>
      ) : !publishOpen ? (
        <Button label="Publish to Marketplace" quiet onPress={() => setPublishOpen(true)} />
      ) : (
        <View style={styles.panel}>
          <Text style={styles.h3}>Publish to Marketplace</Text>
          <TextInput style={styles.input} value={listingTitle} onChangeText={setListingTitle} placeholder="Title" placeholderTextColor={color.boneDim} maxLength={120} />
          <TextInput style={styles.input} value={seller} onChangeText={setSeller} placeholder="Published by" placeholderTextColor={color.boneDim} maxLength={60} />
          <TextInput style={styles.input} value={description} onChangeText={setDescription} placeholder="Description (optional)" placeholderTextColor={color.boneDim} maxLength={1000} multiline />
          {job?.status === 'completed' ? (
            <View style={styles.row}>
              <Switch value={attach} onValueChange={setAttach} />
              <Text style={styles.body}>Attach the music video ({job.provenanceLabel})</Text>
            </View>
          ) : null}
          <View style={styles.row}>
            <Switch value={rights} onValueChange={setRights} />
            <Text style={[styles.body, styles.flex]}>
              I own this song or hold the rights to publish it. Generating it with an AI model does
              not by itself give me rights in every source it drew on.
            </Text>
          </View>
          <Text style={styles.hint}>There is no checkout: listings are unpriced from the phone.</Text>
          <Button label="Publish" disabled={!rights} onPress={() => void publish()} />
          {publishNote !== null ? <Text style={styles.hint}>{publishNote}</Text> : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 14, marginTop: 14 },
  panel: { gap: 10, borderWidth: 1, borderColor: color.indigo800, borderRadius: radius, padding: 14 },
  h3: { color: color.bone, fontSize: 16, fontWeight: '800' },
  body: { color: boneSoft, fontSize: 14, lineHeight: 20 },
  hint: { color: color.boneDim, fontSize: 12, lineHeight: 17 },
  error: { color: color.danger, fontSize: 13 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  input: {
    color: color.bone,
    backgroundColor: color.indigo900,
    borderWidth: 1,
    borderColor: color.indigo700,
    borderRadius: radius,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  button: { backgroundColor: color.brass, borderRadius: radius, paddingVertical: 12, paddingHorizontal: 16, alignSelf: 'flex-start' },
  buttonText: { color: color.indigo950, fontWeight: '800', fontSize: 15 },
  quiet: { borderWidth: 1, borderColor: color.brassDim, borderRadius: radius, paddingVertical: 11, paddingHorizontal: 14, alignSelf: 'flex-start' },
  quietText: { color: color.brass, fontWeight: '700', fontSize: 14 },
  disabled: { opacity: 0.5 },
  pressed: { transform: [{ translateY: 1 }] },
  bar: { height: 6, backgroundColor: color.indigo800, borderRadius: 3, overflow: 'hidden' },
  barFill: { height: 6, backgroundColor: color.brass },
  data: { fontFamily: fontData },
});
