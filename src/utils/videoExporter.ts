import { renderRecapFrame, type LoadedFrame } from './recapRenderer';
import type { AudioAnalysis, RecapConfig } from '../types/recap';

export async function exportRecapVideo(
  frames: LoadedFrame[],
  config: RecapConfig,
  onProgress: (pct: number) => void,
  audioAnalysis?: AudioAnalysis | null
): Promise<Blob> {
  const width = config.aspectRatio === '9:16' ? 1080 : 1920;
  const height = config.aspectRatio === '9:16' ? 1920 : 1080;
  const fps = 30;
  const totalDuration = Math.max(frames.length * config.secondsPerPhoto, 1);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const canvasStream = canvas.captureStream(fps);
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

  // Mix in background music track if available
  let audioCtx: AudioContext | null = null;
  let audioSource: AudioBufferSourceNode | null = null;
  if (audioAnalysis?.audioBuffer) {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      audioCtx = new AudioCtx();
      const dest = audioCtx.createMediaStreamDestination();
      audioSource = audioCtx.createBufferSource();
      audioSource.buffer = audioAnalysis.audioBuffer;
      audioSource.loop = true;

      // Gentle fade out on the last 1.2s
      const gain = audioCtx.createGain();
      gain.gain.setValueAtTime(1, audioCtx.currentTime);
      if (totalDuration > 1.5) {
        gain.gain.setValueAtTime(1, audioCtx.currentTime + totalDuration - 1.2);
        gain.gain.linearRampToValueAtTime(0, audioCtx.currentTime + totalDuration);
      }

      audioSource.connect(gain);
      gain.connect(dest);
      tracks.push(...dest.stream.getAudioTracks());
    } catch {
      audioCtx = null;
      audioSource = null;
    }
  }

  const combinedStream = new MediaStream(tracks);
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';

  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: 6_000_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  return new Promise((resolve, reject) => {
    recorder.onerror = (e) => {
      audioSource?.stop();
      audioCtx?.close().catch(() => {});
      reject(e);
    };
    recorder.onstop = () => {
      audioSource?.stop();
      audioCtx?.close().catch(() => {});
      resolve(new Blob(chunks, { type: mimeType }));
    };

    recorder.start();
    if (audioSource && audioCtx) {
      audioSource.start(audioCtx.currentTime);
    }

    const startTime = performance.now();
    const step = () => {
      const elapsedSec = (performance.now() - startTime) / 1000;
      if (elapsedSec >= totalDuration) {
        onProgress(100);
        recorder.stop();
        return;
      }

      renderRecapFrame(
        ctx,
        width,
        height,
        frames,
        config,
        elapsedSec,
        audioAnalysis
      );
      onProgress(Math.min(99, Math.round((elapsedSec / totalDuration) * 100)));
      setTimeout(step, 1000 / fps);
    };

    step();
  });
}
