import {
  MONTH_NAMES,
  type AudioAnalysis,
  type PhotoItem,
  type RecapConfig,
  type RecapTemplateId,
} from '../types/recap';
import { getBeatPulseAt, getBeatSyncedSlideState } from './audioAnalyzer';

export interface LoadedFrame {
  photo: PhotoItem;
  img: HTMLImageElement;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3);
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  scale = 1
) {
  const imgRatio = img.naturalWidth / Math.max(img.naturalHeight, 1);
  const boxRatio = w / Math.max(h, 1);

  // 1. Blurred ambient backdrop so the frame always looks full
  let bgW: number;
  let bgH: number;
  if (imgRatio > boxRatio) {
    bgH = h * 1.08;
    bgW = bgH * imgRatio;
  } else {
    bgW = w * 1.08;
    bgH = bgW / imgRatio;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.save();
  ctx.filter = 'blur(18px) brightness(0.65)';
  ctx.drawImage(img, x + (w - bgW) / 2, y + (h - bgH) / 2, bgW, bgH);
  ctx.restore();

  // 2. Crisp contain-fit foreground so the entire photo is visible without cropping
  let drawW: number;
  let drawH: number;
  if (imgRatio > boxRatio) {
    drawW = w * scale;
    drawH = drawW / imgRatio;
  } else {
    drawH = h * scale;
    drawW = drawH * imgRatio;
  }

  const dx = x + (w - drawW) / 2;
  const dy = y + (h - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();
}

function drawGridBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  bg = '#0d0d0f',
  line = '#1f1f24'
) {
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const step = Math.round(width / 12);
  ctx.strokeStyle = line;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let x = step; x < width; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = step; y < height; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
}

function drawPolaroidCard(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  cx: number,
  cy: number,
  cardW: number,
  cardH: number,
  angleDeg: number,
  caption?: string,
  alpha = 1,
  scale = 1
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.rotate((angleDeg * Math.PI) / 180);
  ctx.scale(scale, scale);

  // Drop shadow
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 14;

  ctx.fillStyle = '#faf9f6';
  ctx.fillRect(-cardW / 2, -cardH / 2, cardW, cardH);

  ctx.shadowColor = 'transparent';

  const pad = cardW * 0.065;
  const bottomPad = caption ? cardH * 0.16 : cardW * 0.12;
  const imgW = cardW - pad * 2;
  const imgH = cardH - pad - bottomPad;

  drawCoverImage(ctx, img, -cardW / 2 + pad, -cardH / 2 + pad, imgW, imgH, 1.02);

  if (caption) {
    ctx.fillStyle = '#262626';
    ctx.font = `700 ${Math.round(cardW * 0.095)}px "Caveat", cursive, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(caption, 0, cardH / 2 - bottomPad / 2 + 2);
  }

  ctx.restore();
}

export function renderRecapFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frames: LoadedFrame[],
  config: RecapConfig,
  timeSec: number,
  audioAnalysis?: AudioAnalysis | null
) {
  if (frames.length === 0) {
    drawGridBackground(ctx, width, height);
    ctx.fillStyle = '#9b9a97';
    ctx.font = `500 ${Math.round(width * 0.032)}px "Inter", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('Import photos to preview your recap', width / 2, height / 2);
    return;
  }

  const beatPulse = config.beatSyncEnabled
    ? getBeatPulseAt(audioAnalysis, timeSec)
    : 0;
  const beatScale = 1 + beatPulse * 0.028;

  ctx.save();
  if (beatScale !== 1) {
    ctx.translate(width / 2, height / 2);
    ctx.scale(beatScale, beatScale);
    ctx.translate(-width / 2, -height / 2);
  }
  renderRecapScene(ctx, width, height, frames, config, timeSec, audioAnalysis);
  ctx.restore();
}

function renderRecapScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frames: LoadedFrame[],
  config: RecapConfig,
  timeSec: number,
  audioAnalysis?: AudioAnalysis | null
) {
  const perPhoto = config.secondsPerPhoto;
  const { currentIdx, localT } = getBeatSyncedSlideState(
    frames.length,
    perPhoto,
    timeSec,
    audioAnalysis,
    config.beatSyncEnabled
  );
  const current = frames[currentIdx];
  const prev = frames[Math.max(0, currentIdx - 1)];
  if (!current) return;

  const activeTemplates: RecapTemplateId[] =
    config.enabledTemplates.length > 0 ? config.enabledTemplates : ['polaroid-grid'];
  const segmentSize = Math.max(1, Math.ceil(frames.length / activeTemplates.length));
  const templateIdx = Math.min(
    Math.floor(currentIdx / segmentSize),
    activeTemplates.length - 1
  );
  const activeTemplate = activeTemplates[templateIdx];

  if (activeTemplate === 'polaroid-grid') {
    drawGridBackground(ctx, width, height);

    // Show up to 4 recent polaroids stacked/collaged
    const startIdx = Math.max(0, currentIdx - 3);
    const visible = frames.slice(startIdx, currentIdx + 1);
    const angles = [-7, 5, -4, 6];
    const isPortrait = height > width;
    const cardW = isPortrait ? width * 0.54 : width * 0.34;
    const cardH = cardW * 1.16;

    const offsets = isPortrait
      ? [
          { x: -width * 0.12, y: -height * 0.22 },
          { x: width * 0.14, y: -height * 0.06 },
          { x: -width * 0.1, y: height * 0.12 },
          { x: width * 0.12, y: height * 0.25 },
        ]
      : [
          { x: -width * 0.24, y: -height * 0.08 },
          { x: -width * 0.06, y: height * 0.06 },
          { x: width * 0.12, y: -height * 0.06 },
          { x: width * 0.26, y: height * 0.07 },
        ];

    visible.forEach((f, idx) => {
      const globalIdx = startIdx + idx;
      const isNewest = globalIdx === currentIdx;
      const anim = isNewest ? easeOutCubic(Math.min(localT * 2.4, 1)) : 1;
      const slot = offsets[globalIdx % offsets.length];
      const angle = angles[globalIdx % angles.length];
      const caption = config.showCaptions ? MONTH_NAMES[f.photo.month] : undefined;

      drawPolaroidCard(
        ctx,
        f.img,
        width / 2 + slot.x,
        height / 2 + slot.y + (1 - anim) * 60,
        cardW,
        cardH,
        angle,
        caption,
        anim,
        0.92 + 0.08 * anim
      );
    });

    // Minimal Notion-style header pill
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = `600 ${Math.round(width * 0.028)}px "Inter", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(`${config.title} · ${config.year}`, width / 2, height * 0.06);
    ctx.restore();
    return;
  }

  if (activeTemplate === 'calendar-12') {
    ctx.fillStyle = '#0a0a0b';
    ctx.fillRect(0, 0, width, height);

    const isPortrait = height > width;
    const cols = isPortrait ? 3 : 4;
    const rows = isPortrait ? 4 : 3;
    const gridPadX = width * 0.06;
    const gridPadY = height * 0.1;
    const cellW = (width - gridPadX * 2) / cols;
    const cellH = (height - gridPadY * 2) / rows;
    const cardW = Math.min(cellW * 0.9, cellH * 0.78);
    const cardH = cardW * 1.18;

    const countToShow = Math.min(frames.length, 12);
    for (let i = 0; i < countToShow; i++) {
      const f = frames[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = gridPadX + cellW * (col + 0.5);
      const cy = gridPadY + cellH * (row + 0.5);
      const isActive = i === currentIdx % 12;
      const isRevealed = i <= currentIdx;
      if (!isRevealed) continue;

      const anim = isActive ? easeOutCubic(Math.min(localT * 2.5, 1)) : 1;
      const angle = ((i % 3) - 1) * 3.5;
      const scale = isActive ? 1 + 0.08 * Math.sin(localT * Math.PI) : 0.96;

      drawPolaroidCard(
        ctx,
        f.img,
        cx,
        cy,
        cardW,
        cardH,
        angle,
        MONTH_NAMES[f.photo.month],
        anim,
        scale
      );
    }

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(width * 0.036)}px "Inter", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(`${config.year} IN 12 MONTHS`, width / 2, height * 0.055);
    return;
  }

  if (activeTemplate === 'cinematic-recap') {
    // Full-bleed Ken Burns + crossfade
    const zoom = 1 + localT * 0.1;
    if (currentIdx > 0 && localT < 0.2) {
      const fade = localT / 0.2;
      drawCoverImage(ctx, prev.img, 0, 0, width, height, 1.1);
      ctx.save();
      ctx.globalAlpha = fade;
      drawCoverImage(ctx, current.img, 0, 0, width, height, zoom);
      ctx.restore();
    } else {
      drawCoverImage(ctx, current.img, 0, 0, width, height, zoom);
    }

    // Warm cinematic gradient overlay
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, 'rgba(20, 14, 10, 0.45)');
    grad.addColorStop(0.45, 'rgba(20, 14, 10, 0.1)');
    grad.addColorStop(1, 'rgba(20, 14, 10, 0.55)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Serif Title Overlay ("MY 2026 RECAP / A YEAR TO REMEMBER")
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.shadowColor = 'rgba(0,0,0,0.4)';
    ctx.shadowBlur = 18;
    ctx.textAlign = 'center';

    ctx.font = `500 ${Math.round(width * 0.028)}px "Playfair Display", Georgia, serif`;
    ctx.fillText('MY', width / 2, height * 0.13);

    ctx.font = `700 ${Math.round(width * 0.14)}px "Playfair Display", Georgia, serif`;
    ctx.fillText(String(config.year), width / 2, height * 0.24);

    ctx.font = `500 ${Math.round(width * 0.042)}px "Playfair Display", Georgia, serif`;
    ctx.fillText('R E C A P', width / 2, height * 0.295);

    ctx.font = `400 ${Math.round(width * 0.022)}px "Inter", sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.fillText(config.subtitle.toUpperCase(), width / 2, height * 0.34);

    if (config.showCaptions) {
      ctx.font = `500 ${Math.round(width * 0.026)}px "Inter", sans-serif`;
      ctx.fillText(
        `${MONTH_NAMES[current.photo.month]} ${current.photo.date.getDate()}, ${current.photo.year}`,
        width / 2,
        height * 0.92
      );
    }
    ctx.restore();
    return;
  }

  if (activeTemplate === 'film-strip') {
    ctx.fillStyle = '#0c0c0e';
    ctx.fillRect(0, 0, width, height);

    const isPortrait = height > width;
    const stripW = isPortrait ? width * 0.82 : width * 0.94;
    const stripH = isPortrait ? height * 0.94 : height * 0.72;
    const sx = (width - stripW) / 2;
    const sy = (height - stripH) / 2;

    // Film strip base
    ctx.fillStyle = '#18181b';
    ctx.fillRect(sx, sy, stripW, stripH);

    // Continuous film roll position for smooth scrolling
    const continuousPos = timeSec / perPhoto;
    const stepSize = (isPortrait ? stripH * 0.58 : stripW * 0.56) + 28;
    const scrollPx = continuousPos * stepSize;

    // Sprocket holes (left/right for portrait, top/bottom for landscape)
    ctx.fillStyle = '#09090b';
    const holeW = Math.round(Math.min(width, height) * 0.026);
    const holeH = Math.round(holeW * 1.45);
    const holeStep = holeH * 1.9;
    const holeOffset = scrollPx % holeStep;

    if (isPortrait) {
      for (let y = sy - holeOffset; y < sy + stripH - holeH; y += holeStep) {
        if (y < sy + 8) continue;
        ctx.beginPath();
        ctx.roundRect(sx + 14, y, holeW, holeH, 4);
        ctx.roundRect(sx + stripW - 14 - holeW, y, holeW, holeH, 4);
        ctx.fill();
      }
    } else {
      for (let x = sx - holeOffset; x < sx + stripW - holeH; x += holeStep) {
        if (x < sx + 8) continue;
        ctx.beginPath();
        ctx.roundRect(x, sy + 14, holeH, holeW, 4);
        ctx.roundRect(x, sy + stripH - 14 - holeW, holeH, holeW, 4);
        ctx.fill();
      }
    }

    // Main active frame + smooth continuous neighbors
    const frameW = isPortrait ? stripW - (holeW + 28) * 2 : stripW * 0.56;
    const frameH = isPortrait ? stripH * 0.58 : stripH - (holeW + 28) * 2;
    const fx = (width - frameW) / 2;
    const fy = (height - frameH) / 2;

    const centerIdx = Math.floor(continuousPos);
    for (let idx = centerIdx - 1; idx <= centerIdx + 2; idx++) {
      if (idx < 0 || idx >= frames.length) continue;
      const f = frames[idx];
      const dist = idx - continuousPos;
      const shift = dist * stepSize;
      const dx = isPortrait ? fx : fx + shift;
      const dy = isPortrait ? fy + shift : fy;

      ctx.save();
      ctx.globalAlpha = Math.max(0.25, 1 - Math.abs(dist) * 0.55);
      ctx.fillStyle = '#09090b';
      ctx.beginPath();
      ctx.roundRect(dx - 6, dy - 6, frameW + 12, frameH + 12, 6);
      ctx.fill();

      drawCoverImage(ctx, f.img, dx, dy, frameW, frameH, 1);

      // Subtle film frame number
      ctx.fillStyle = '#f59e0b';
      ctx.font = `600 ${Math.round(Math.min(width, height) * 0.022)}px monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(
        `35MM · ${config.year} #${String(idx + 1).padStart(2, '0')}`,
        dx + 6,
        dy - 14
      );
      if (config.showCaptions && Math.abs(dist) < 0.5) {
        ctx.textAlign = 'right';
        ctx.fillText(MONTH_NAMES[f.photo.month], dx + frameW - 6, dy + frameH + 24);
      }
      ctx.restore();
    }
    return;
  }

  if (activeTemplate === 'bento-notion') {
    ctx.fillStyle = '#f7f7f5';
    ctx.fillRect(0, 0, width, height);

    const pad = width * 0.06;
    const cardW = width - pad * 2;
    const cardH = height * 0.62;
    const cardY = height * 0.19;

    // Notion card
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.08)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(pad, cardY, cardW, cardH, 18);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = '#e9e9e7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(pad, cardY, cardW, cardH, 18);
    ctx.stroke();

    // Photo inside Notion card
    const imgPad = 18;
    drawCoverImage(
      ctx,
      current.img,
      pad + imgPad,
      cardY + imgPad,
      cardW - imgPad * 2,
      cardH - imgPad * 2 - 56,
      1.02 + localT * 0.05
    );

    // Notion tag pill & title
    ctx.fillStyle = '#37352f';
    ctx.font = `700 ${Math.round(width * 0.032)}px "Inter", sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `${MONTH_NAMES[current.photo.month]} ${current.photo.year}`,
      pad + imgPad,
      cardY + cardH - 26
    );

    ctx.fillStyle = '#2383e2';
    ctx.font = `600 ${Math.round(width * 0.024)}px "Inter", sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText(config.title, pad + cardW - imgPad, cardY + cardH - 26);
    return;
  }

  if (activeTemplate === 'magazine-cover') {
    drawCoverImage(ctx, current.img, 0, 0, width, height, 1.02 + localT * 0.04);

    // Subtle dark gradient for editorial legibility
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, 'rgba(0,0,0,0.45)');
    grad.addColorStop(0.3, 'rgba(0,0,0,0)');
    grad.addColorStop(0.75, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Thin editorial inner border
    const margin = Math.round(Math.min(width, height) * 0.045);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(margin, margin, width - margin * 2, height - margin * 2);

    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = `600 ${Math.round(width * 0.024)}px "Inter", sans-serif`;
    ctx.fillText(
      `ISSUE NO. ${String(currentIdx + 1).padStart(2, '0')} · ${config.year}`,
      width / 2,
      margin + 36
    );

    ctx.font = `700 ${Math.round(width * 0.09)}px "Playfair Display", Georgia, serif`;
    ctx.fillText(MONTH_NAMES[current.photo.month], width / 2, height - margin - 42);

    if (config.showCaptions) {
      ctx.font = `400 ${Math.round(width * 0.022)}px "Inter", sans-serif`;
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText(config.subtitle, width / 2, height - margin - 14);
    }
    ctx.restore();
    return;
  }

  if (activeTemplate === 'split-duo') {
    ctx.fillStyle = '#111113';
    ctx.fillRect(0, 0, width, height);

    const next = frames[Math.min(currentIdx + 1, frames.length - 1)];
    const isPortrait = height > width;
    const gap = 12;
    const pad = 24;

    if (isPortrait) {
      const boxW = width - pad * 2;
      const boxH = (height - pad * 2 - gap) / 2;
      drawCoverImage(ctx, current.img, pad, pad, boxW, boxH, 1.02);
      drawCoverImage(ctx, next.img, pad, pad + boxH + gap, boxW, boxH, 1.02);
    } else {
      const boxW = (width - pad * 2 - gap) / 2;
      const boxH = height - pad * 2;
      drawCoverImage(ctx, current.img, pad, pad, boxW, boxH, 1.02);
      drawCoverImage(ctx, next.img, pad + boxW + gap, pad, boxW, boxH, 1.02);
    }

    if (config.showCaptions) {
      ctx.save();
      ctx.fillStyle = 'rgba(17,17,19,0.78)';
      const pillW = Math.round(width * 0.36);
      const pillH = 34;
      ctx.beginPath();
      ctx.roundRect((width - pillW) / 2, height / 2 - pillH / 2, pillW, pillH, 99);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = `600 ${Math.round(width * 0.024)}px "Inter", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `${MONTH_NAMES[current.photo.month]} · ${config.year}`,
        width / 2,
        height / 2 + 1
      );
      ctx.restore();
    }
    return;
  }

  if (activeTemplate === 'spotify-wrapped') {
    const palettes = [
      ['#4c1d95', '#db2777'],
      ['#065f46', '#0284c7'],
      ['#9a3412', '#eab308'],
      ['#1e3a8a', '#7c3aed'],
    ];
    const [c1, c2] = palettes[currentIdx % palettes.length];
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    const cardW = width * 0.78;
    const cardH = height * 0.56;
    const cx = (width - cardW) / 2;
    const cy = height * 0.24;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 14;
    ctx.fillStyle = '#111';
    ctx.beginPath();
    ctx.roundRect(cx, cy, cardW, cardH, 22);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(cx, cy, cardW, cardH, 22);
    ctx.clip();
    drawCoverImage(ctx, current.img, cx, cy, cardW, cardH, 1.02 + localT * 0.05);
    ctx.restore();

    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = `800 ${Math.round(width * 0.055)}px "Inter", sans-serif`;
    ctx.fillText(`${config.year} WRAPPED`, width / 2, height * 0.14);

    if (config.showCaptions) {
      ctx.font = `700 ${Math.round(width * 0.036)}px "Inter", sans-serif`;
      ctx.fillText(MONTH_NAMES[current.photo.month], width / 2, height * 0.88);
    }
    ctx.restore();
    return;
  }

  if (activeTemplate === 'apple-memory') {
    // Deep ambient blurred photo background
    ctx.save();
    ctx.filter = 'blur(42px) saturate(1.4) brightness(0.55)';
    ctx.drawImage(current.img, -width * 0.1, -height * 0.1, width * 1.2, height * 1.2);
    ctx.restore();

    const cardW = width * 0.84;
    const cardH = height * 0.64;
    const cx = (width - cardW) / 2;
    const cy = height * 0.16;
    const lift = (1 - easeOutCubic(Math.min(localT * 2.5, 1))) * 30;

    // Frosted glass frame
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 40;
    ctx.shadowOffsetY = 18;
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.roundRect(cx - 10, cy + lift - 10, cardW + 20, cardH + 20, 28);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(cx - 10, cy + lift - 10, cardW + 20, cardH + 20, 28);
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(cx, cy + lift, cardW, cardH, 20);
    ctx.clip();
    drawCoverImage(ctx, current.img, cx, cy + lift, cardW, cardH, 1.01 + localT * 0.05);
    ctx.restore();

    // Clean SF-style floating pill at bottom
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    const pillW = Math.min(width * 0.68, 420);
    const pillH = 56;
    const px = (width - pillW) / 2;
    const py = height * 0.855;
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 99);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(width * 0.032)}px "Inter", sans-serif`;
    ctx.fillText(
      `${MONTH_NAMES[current.photo.month]} · ${config.year}`,
      width / 2,
      py + pillH / 2
    );
    ctx.restore();
    return;
  }

  if (activeTemplate === 'vhs-camcorder') {
    drawCoverImage(ctx, current.img, 0, 0, width, height, 1.02 + localT * 0.03);

    // Subtle warm nostalgic tint
    ctx.fillStyle = 'rgba(30, 20, 5, 0.14)';
    ctx.fillRect(0, 0, width, height);

    // CRT scanlines
    ctx.fillStyle = 'rgba(0, 0, 0, 0.18)';
    for (let y = 0; y < height; y += 6) {
      ctx.fillRect(0, y, width, 2);
    }

    // Camcorder OSD (On-Screen Display)
    const pad = Math.round(width * 0.06);
    const blink = Math.floor(timeSec * 2) % 2 === 0;
    ctx.save();
    ctx.font = `700 ${Math.round(width * 0.036)}px monospace`;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 4;
    ctx.fillStyle = '#4ade80';
    ctx.textAlign = 'left';
    ctx.fillText(blink ? '▶ PLAY' : '  PLAY', pad, pad + 18);

    ctx.textAlign = 'right';
    const mins = String(Math.floor(timeSec / 60)).padStart(2, '0');
    const secs = String(Math.floor(timeSec % 60)).padStart(2, '0');
    ctx.fillText(`SP 00:${mins}:${secs}`, width - pad, pad + 18);

    // Classic amber/white date stamp at bottom left
    ctx.fillStyle = '#fbbf24';
    ctx.textAlign = 'left';
    ctx.font = `700 ${Math.round(width * 0.032)}px monospace`;
    const d = current.photo.date;
    ctx.fillText(
      `${MONTH_NAMES[current.photo.month].slice(0, 3)}. ${String(d.getDate()).padStart(2, '0')} ${current.photo.year}`,
      pad,
      height - pad
    );
    ctx.restore();
    return;
  }

  if (activeTemplate === 'a24-cinema') {
    ctx.fillStyle = '#050505';
    ctx.fillRect(0, 0, width, height);

    // Anamorphic 2.39:1 letterbox box centered
    const boxW = width;
    const boxH = Math.min(height * 0.62, width / 1.85);
    const by = (height - boxH) / 2;

    drawCoverImage(ctx, current.img, 0, by, boxW, boxH, 1.0 + localT * 0.08);

    // Prestige film vignette
    const vig = ctx.createRadialGradient(
      width / 2,
      height / 2,
      boxW * 0.2,
      width / 2,
      height / 2,
      boxW * 0.75
    );
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.48)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, by, boxW, boxH);

    // Minimalist tracked-out serif credits in the top/bottom black bars
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.textAlign = 'center';
    ctx.font = `500 ${Math.round(width * 0.022)}px "Playfair Display", Georgia, serif`;
    ctx.fillText(
      `C H A P T E R   ${String(currentIdx + 1).padStart(2, '0')}   ·   ${MONTH_NAMES[current.photo.month].split('').join(' ')}`,
      width / 2,
      by - 28
    );

    if (config.showCaptions) {
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.font = `400 ${Math.round(width * 0.02)}px "Inter", sans-serif`;
      ctx.fillText(
        `${config.title.toUpperCase()}   (${config.year})`,
        width / 2,
        by + boxH + 36
      );
    }
    ctx.restore();
    return;
  }

  if (activeTemplate === 'scrapbook-tape') {
    // Warm cream journal paper background
    ctx.fillStyle = '#f5efe6';
    ctx.fillRect(0, 0, width, height);

    // Subtle dot grid like a bullet journal
    ctx.fillStyle = '#dfd5c5';
    const dotStep = Math.round(width / 16);
    for (let x = dotStep; x < width; x += dotStep) {
      for (let y = dotStep; y < height; y += dotStep) {
        ctx.fillRect(x, y, 2, 2);
      }
    }

    const cardW = width * 0.76;
    const cardH = cardW * 1.18;
    const cx = width / 2;
    const cy = height * 0.48;
    const angle = ((currentIdx % 2 === 0 ? -1 : 1) * 3.5);
    const pop = easeOutCubic(Math.min(localT * 2.4, 1));

    ctx.save();
    ctx.translate(cx, cy + (1 - pop) * 30);
    ctx.rotate((angle * Math.PI) / 180);

    // Paper card shadow
    ctx.shadowColor = 'rgba(70, 50, 30, 0.22)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 12;
    ctx.fillStyle = '#fffdf9';
    ctx.fillRect(-cardW / 2, -cardH / 2, cardW, cardH);
    ctx.shadowColor = 'transparent';

    const pad = cardW * 0.06;
    const bottomPad = cardH * 0.16;
    drawCoverImage(
      ctx,
      current.img,
      -cardW / 2 + pad,
      -cardH / 2 + pad,
      cardW - pad * 2,
      cardH - pad - bottomPad,
      1
    );

    // Handwritten journal caption
    ctx.fillStyle = '#4a3f35';
    ctx.font = `700 ${Math.round(cardW * 0.095)}px "Caveat", cursive, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `${MONTH_NAMES[current.photo.month].toLowerCase()} '${String(current.photo.year).slice(-2)} ✨`,
      0,
      cardH / 2 - bottomPad / 2 + 2
    );

    // Washi tape strips on top-left and top-right corners
    const drawTape = (tx: number, ty: number, rot: number, color: string) => {
      ctx.save();
      ctx.translate(tx, ty);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.fillStyle = color;
      ctx.fillRect(-cardW * 0.14, -14, cardW * 0.28, 28);
      ctx.restore();
    };
    drawTape(-cardW * 0.34, -cardH * 0.48, -28, 'rgba(217, 160, 91, 0.72)');
    drawTape(cardW * 0.34, -cardH * 0.48, 24, 'rgba(130, 168, 148, 0.72)');

    ctx.restore();
    return;
  }

  // 'moment-memories'
  const zoom = 1.02 + localT * 0.08;
  drawCoverImage(ctx, current.img, 0, 0, width, height, zoom);

  const grad = ctx.createLinearGradient(0, height * 0.3, 0, height * 0.75);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(0.5, 'rgba(0,0,0,0.35)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 16;

  ctx.fillStyle = '#ffffff';
  ctx.font = `400 ${Math.round(width * 0.095)}px "Great Vibes", cursive`;
  ctx.fillText('Moment', width / 2 - width * 0.12, height * 0.47);

  ctx.font = `400 ${Math.round(width * 0.036)}px "Inter", sans-serif`;
  ctx.fillText('Become', width / 2 + width * 0.16, height * 0.47);

  ctx.font = `800 ${Math.round(width * 0.088)}px "Inter", sans-serif`;
  ctx.fillText('MEMORIES', width / 2, height * 0.545);

  if (config.showCaptions) {
    ctx.font = `500 ${Math.round(width * 0.024)}px "Inter", sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(
      `${MONTH_NAMES[current.photo.month]} ${current.photo.year}`,
      width / 2,
      height * 0.92
    );
  }
  ctx.restore();
}
