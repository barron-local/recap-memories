import type { AudioAnalysis } from '../types/recap';

/**
 * Decodes an uploaded audio file, isolates low-frequency rhythm energy,
 * detects beat peaks & BPM, and computes a smooth beat pulse curve.
 */
export async function analyzeAudioTrack(file: File): Promise<AudioAnalysis> {
  const arrayBuffer = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();

  let audioBuffer: AudioBuffer;
  try {
    audioBuffer = await ctx.decodeAudioData(arrayBuffer);
  } finally {
    await ctx.close().catch(() => {});
  }

  // Isolate kick/bass rhythm (< 160Hz) via OfflineAudioContext when possible
  let rhythmSamples: Float32Array;
  let sampleRate = audioBuffer.sampleRate;

  try {
    const offline = new OfflineAudioContext(
      1,
      audioBuffer.length,
      audioBuffer.sampleRate
    );
    const source = offline.createBufferSource();
    source.buffer = audioBuffer;

    const filter = offline.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 160;

    source.connect(filter);
    filter.connect(offline.destination);
    source.start(0);

    const filtered = await offline.startRendering();
    rhythmSamples = filtered.getChannelData(0);
    sampleRate = filtered.sampleRate;
  } catch {
    rhythmSamples = audioBuffer.getChannelData(0);
  }

  // Compute RMS energy at 50 Hz (every 20ms)
  const curveRate = 50;
  const windowSize = Math.max(1, Math.floor(sampleRate / curveRate));
  const rawCurve: number[] = [];

  for (let i = 0; i < rhythmSamples.length; i += windowSize) {
    let sumSq = 0;
    const end = Math.min(i + windowSize, rhythmSamples.length);
    for (let j = i; j < end; j++) {
      sumSq += rhythmSamples[j] * rhythmSamples[j];
    }
    rawCurve.push(Math.sqrt(sumSq / Math.max(1, end - i)));
  }

  const maxEnergy = Math.max(...rawCurve, 0.0001);
  const energyCurve = rawCurve.map((v) => Math.min(1, v / maxEnergy));

  // Detect beat peaks using local moving average threshold
  const beatTimes: number[] = [];
  const halfWin = 15; // +/- 300ms local window
  const minGapSec = 0.28; // max ~214 BPM
  let lastBeat = -minGapSec;

  for (let i = 1; i < energyCurve.length - 1; i++) {
    const cur = energyCurve[i];
    if (cur < energyCurve[i - 1] || cur < energyCurve[i + 1]) continue;

    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - halfWin); k <= Math.min(energyCurve.length - 1, i + halfWin); k++) {
      sum += energyCurve[k];
      count++;
    }
    const localAvg = sum / Math.max(1, count);
    const timeSec = i / curveRate;

    if (cur > localAvg * 1.28 && cur > 0.22 && timeSec - lastBeat >= minGapSec) {
      beatTimes.push(Number(timeSec.toFixed(3)));
      lastBeat = timeSec;
    }
  }

  // Estimate BPM from median inter-beat interval
  let bpm = 120;
  if (beatTimes.length >= 4) {
    const intervals: number[] = [];
    for (let i = 1; i < beatTimes.length; i++) {
      const diff = beatTimes[i] - beatTimes[i - 1];
      if (diff >= 0.28 && diff <= 1.5) intervals.push(diff);
    }
    if (intervals.length > 0) {
      intervals.sort((a, b) => a - b);
      const medianInterval = intervals[Math.floor(intervals.length / 2)];
      let est = Math.round(60 / medianInterval);
      while (est < 75) est *= 2;
      while (est > 165) est = Math.round(est / 2);
      bpm = est;
    }
  }

  // Pick a transition interval aligned to musical bars (4 beats, or 2 beats if slow)
  const beatDur = 60 / bpm;
  let beatsPerPhoto = 4;
  if (beatDur * 4 > 3.0) beatsPerPhoto = 2;
  if (beatDur * 2 < 1.2) beatsPerPhoto = 4;
  const recommendedSecondsPerPhoto = Number(
    Math.min(4.0, Math.max(1.0, beatDur * beatsPerPhoto)).toFixed(2)
  );

  return {
    bpm,
    duration: audioBuffer.duration,
    beatTimes,
    energyCurve,
    sampleRateHz: curveRate,
    recommendedSecondsPerPhoto,
    audioBuffer,
  };
}

/**
 * Returns a smooth 0..1 beat pulse value at the given playback time.
 */
export function getBeatPulseAt(
  analysis: AudioAnalysis | null | undefined,
  timeSec: number
): number {
  if (!analysis || analysis.energyCurve.length === 0) return 0;
  const loopTime = analysis.duration > 0 ? timeSec % analysis.duration : timeSec;
  const idx = Math.min(
    analysis.energyCurve.length - 1,
    Math.max(0, Math.floor(loopTime * analysis.sampleRateHz))
  );
  const raw = analysis.energyCurve[idx];
  // Emphasize strong beats for a crisp visual pulse
  return raw > 0.45 ? Math.min(1, (raw - 0.45) / 0.55) : raw * 0.25;
}

/**
 * Computes slide index and local transition progress, snapping cuts directly
 * onto detected beat peaks when beatSync is active.
 */
export function getBeatSyncedSlideState(
  frameCount: number,
  secondsPerPhoto: number,
  timeSec: number,
  analysis?: AudioAnalysis | null,
  beatSyncEnabled = false
): { currentIdx: number; localT: number } {
  if (frameCount <= 0) return { currentIdx: 0, localT: 0 };

  if (!beatSyncEnabled || !analysis || analysis.beatTimes.length < 2) {
    const currentIdx = Math.max(
      0,
      Math.min(Math.floor(timeSec / secondsPerPhoto), frameCount - 1)
    );
    const localT = (timeSec % secondsPerPhoto) / secondsPerPhoto;
    return { currentIdx, localT };
  }

  // Build cut timestamps aligned to actual detected beats near every target multiple
  const cuts: number[] = [0];
  const beats = analysis.beatTimes;
  for (let i = 1; i < frameCount; i++) {
    const target = i * secondsPerPhoto;
    const loopTarget = analysis.duration > 0 ? target % analysis.duration : target;
    const loopOffset = target - loopTarget;

    // Find closest detected beat within +/- 0.35s
    let closest = loopTarget;
    let bestDist = 0.35;
    for (const b of beats) {
      const dist = Math.abs(b - loopTarget);
      if (dist < bestDist) {
        bestDist = dist;
        closest = b;
      }
    }
    const candidate = loopOffset + closest;
    cuts.push(candidate > cuts[cuts.length - 1] + 0.4 ? candidate : target);
  }
  cuts.push(cuts[cuts.length - 1] + secondsPerPhoto);

  let currentIdx = 0;
  for (let i = 0; i < frameCount; i++) {
    if (timeSec >= cuts[i]) currentIdx = i;
  }
  const segStart = cuts[currentIdx];
  const segEnd = cuts[currentIdx + 1] ?? segStart + secondsPerPhoto;
  const localT = Math.min(
    1,
    Math.max(0, (timeSec - segStart) / Math.max(0.1, segEnd - segStart))
  );
  return { currentIdx, localT };
}
