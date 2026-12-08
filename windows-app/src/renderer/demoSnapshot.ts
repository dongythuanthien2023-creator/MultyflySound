import { Arrangement, SoundItem, StackLane, VideoAnalysis, VideoThumbnail } from '../core/models';

function drawDemoFrame(w: number, h: number, shot: number, timeSec: number): string {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;

  if (shot === 1) {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#070b1c');
    grad.addColorStop(1, '#121b36');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    // Moon
    g.fillStyle = 'rgba(218, 228, 255, 0.85)';
    g.beginPath();
    g.arc(w * 0.76, h * 0.25, h * 0.08, 0, Math.PI * 2);
    g.fill();

    // City skyline
    const cols = 14;
    for (let i = 0; i < cols; i++) {
      const bw = w / cols - 4;
      const bh = h * (0.28 + ((i * 37) % 10) * 0.042);
      const bx = i * (w / cols) + 2;
      const by = h - bh;
      g.fillStyle = '#0a0d16';
      g.fillRect(bx, by, bw, bh);
      g.fillStyle = 'rgba(237, 189, 107, 0.48)';
      for (let wy = by + 8; wy < h - 10; wy += 12) {
        for (let wx = bx + 6; wx < bx + bw - 6; wx += 10) {
          if ((wx + wy + i) % 3 !== 0) g.fillRect(wx, wy, 4, 6);
        }
      }
    }
  } else if (shot === 2) {
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#12091c');
    grad.addColorStop(0.5, '#1f1030');
    grad.addColorStop(1, '#081b29');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    // Neon speed lines
    for (let i = 0; i < 18; i++) {
      g.strokeStyle = i % 2 === 0 ? 'rgba(89, 209, 250, 0.72)' : 'rgba(237, 189, 107, 0.68)';
      g.lineWidth = 2 + (i % 3);
      const y = (h * (i + 1)) / 19;
      g.beginPath();
      g.moveTo(w * 0.08, y);
      g.lineTo(w * (0.55 + ((i * 19) % 40) * 0.01), y + (y - h / 2) * 0.25);
      g.stroke();
    }
  } else if (shot === 3) {
    const grad = g.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w * 0.6);
    grad.addColorStop(0, '#133848');
    grad.addColorStop(1, '#060c12');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    for (let r = 1; r <= 5; r++) {
      g.strokeStyle = `rgba(89, 209, 250, ${0.55 - r * 0.08})`;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(w / 2, h / 2, r * (h * 0.085), 0, Math.PI * 2);
      g.stroke();
    }
  } else {
    const grad = g.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w * 0.65);
    grad.addColorStop(0, '#2a2010');
    grad.addColorStop(1, '#09090c');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    g.strokeStyle = 'rgba(237, 189, 107, 0.6)';
    g.lineWidth = 2;
    g.strokeRect(w * 0.18, h * 0.28, w * 0.64, h * 0.44);

    g.fillStyle = '#EDBD6B';
    g.font = `bold ${Math.round(h * 0.095)}px "Segoe UI", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('TNDP × FCXPVN', w / 2, h * 0.45);

    g.fillStyle = '#A7A7B3';
    g.font = `600 ${Math.round(h * 0.048)}px "Segoe UI", sans-serif`;
    g.fillText(`MULTIPLYSOUND STUDIO · ${timeSec.toFixed(1)}s`, w / 2, h * 0.58);
  }

  return c.toDataURL('image/jpeg', 0.85);
}

export function buildSnapshotDemoState(): {
  items: SoundItem[];
  personalRoots: string[];
  analysis: VideoAnalysis;
  heroFrameUrl: string;
  stack: StackLane[];
  arrangement: Arrangement;
  syntheticPeaks: Map<string, number[]>;
} {
  const mkVariants = (stem: string) => {
    const out: Record<number, string> = {};
    for (let r = 0; r < 12; r++) out[r] = `C:\\SFX\\${stem}_${r}.wav`;
    return out;
  };

  const items: SoundItem[] = [
    {
      id: 'm1',
      name: 'Midnight Obsidian Drone',
      rawName: 'Midnight Obsidian Drone',
      pack: 'FILM SCORE SOUND PACK pt 1',
      categoryID: 'p1:Pads',
      category: 'Pads & Drones',
      order: 1,
      categoryOrder: 1,
      tonality: 'minor',
      isOneShot: false,
      variants: mkVariants('Midnight_Drone'),
      duration: 16.0,
      sampleRate: 48000,
    },
    {
      id: 'm2',
      name: 'Cyber Action Pulse 120',
      rawName: 'Cyber Action Pulse 120',
      pack: 'FILM SCORE SOUND PACK pt 1',
      categoryID: 'p1:Rhythm',
      category: 'Rhythms',
      order: 2,
      categoryOrder: 2,
      tonality: 'minor',
      bpm: 120,
      isOneShot: false,
      variants: mkVariants('Cyber_Pulse'),
      duration: 8.0,
      sampleRate: 48000,
    },
    {
      id: 'm3',
      name: 'Sub Braam Impact Hit',
      rawName: 'Sub Braam Impact Hit',
      pack: 'FILM SCORE SOUND PACK pt 2',
      categoryID: 'p2:Hits',
      category: 'Melodic Hits',
      order: 3,
      categoryOrder: 1,
      tonality: 'minor',
      isOneShot: true,
      variants: mkVariants('Sub_Braam_Hit'),
      duration: 3.4,
      sampleRate: 48000,
    },
    {
      id: 'm4',
      name: 'Tension Horizon Riser',
      rawName: 'Tension Horizon Riser',
      pack: 'FILM SCORE SOUND PACK pt 2',
      categoryID: 'p2:Risers',
      category: 'Risers & Swells',
      order: 4,
      categoryOrder: 2,
      tonality: 'minor',
      isOneShot: true,
      variants: mkVariants('Horizon_Riser'),
      duration: 3.8,
      sampleRate: 48000,
    },
    {
      id: 'my:1',
      name: 'Hyper Whoosh Transition',
      rawName: 'Hyper Whoosh Transition',
      pack: 'Kho SFX Dựng Phim PC',
      categoryID: 'my:Whooshes',
      category: 'Whooshes',
      order: 5,
      categoryOrder: 1,
      tonality: 'atonal',
      isOneShot: true,
      variants: {},
      singlePath: 'D:\\KhoSFX\\Hyper_Whoosh_Transition.wav',
      duration: 2.0,
      sampleRate: 48000,
    },
    {
      id: 'my:2',
      name: 'Cinematic Titan Boom',
      rawName: 'Cinematic Titan Boom',
      pack: 'Kho SFX Dựng Phim PC',
      categoryID: 'my:Booms',
      category: 'Booms',
      order: 6,
      categoryOrder: 2,
      tonality: 'atonal',
      isOneShot: true,
      variants: {},
      singlePath: 'D:\\KhoSFX\\Cinematic_Titan_Boom.wav',
      duration: 3.2,
      sampleRate: 48000,
    },
    {
      id: 'my:3',
      name: 'Night City Rain Ambience',
      rawName: 'Night City Rain Ambience',
      pack: 'Kho SFX Dựng Phim PC',
      categoryID: 'my:Ambience',
      category: 'Ambience',
      order: 7,
      categoryOrder: 3,
      tonality: 'atonal',
      isOneShot: false,
      variants: {},
      singlePath: 'D:\\KhoSFX\\Night_City_Rain.wav',
      duration: 15.0,
      sampleRate: 48000,
    },
  ];

  const filmstrip: VideoThumbnail[] = [];
  for (let i = 0; i < 10; i++) {
    const t = i * 1.5 + 0.5;
    const shot = t < 3.8 ? 1 : t < 7.6 ? 2 : t < 11.8 ? 3 : 4;
    filmstrip.push({
      id: `ft_${i}`,
      time: t,
      dataUrl: drawDemoFrame(320, 180, shot, t),
    });
  }

  const heroFrameUrl = drawDemoFrame(960, 540, 1, 2.4);

  const audioPeaks = Array.from({ length: 160 }, (_, i) => {
    const beat = Math.abs(Math.sin(i * 0.36));
    const accent = Math.abs(i - 40) < 4 || Math.abs(i - 80) < 4 || Math.abs(i - 125) < 5 ? 0.96 : 0.35;
    return Math.min(1, 0.16 + beat * 0.45 + accent * 0.38);
  });

  const analysis: VideoAnalysis = {
    filePath: 'D:\\Projects\\Trailer_TNDP_FCXPVN_4K.mp4',
    fileName: 'Trailer_TNDP_FCXPVN_4K.mp4',
    duration: 15.0,
    width: 1920,
    height: 1080,
    fps: 30,
    hasAudio: true,
    audioPeaks,
    meanAudioRMS: 0.08,
    detectedMusicKey: { root: 9, mode: 'minor' },
    detectedMusicBPM: 120,
    events: [
      { id: 'ev1', time: 3.8, kind: 'cut', strength: 0.86, detail: 'Chuyển cảnh sang cao tốc Neon' },
      { id: 'ev2', time: 6.1, kind: 'motionPeak', strength: 0.78, detail: 'Lia máy tốc độ cao' },
      { id: 'ev3', time: 7.6, kind: 'cut', strength: 0.91, detail: 'Cắt cảnh mạnh vào tâm chấn' },
      { id: 'ev4', time: 11.8, kind: 'titleCard', strength: 0.96, detail: 'Hiện Logo TNDP x FCXPVN' },
      { id: 'ev5', time: 11.9, kind: 'flash', strength: 0.88, detail: 'Chớp sáng điểm chốt Logo' },
    ],
    shots: [
      { id: 'sh1', index: 1, start: 0, end: 3.8, viTags: ['ban đêm', 'đô thị'], motion: 0.25, brightness: 0.22, summary: 'Cảnh 1: Toàn cảnh thành phố đêm', keyframeTime: 1.9 },
      { id: 'sh2', index: 2, start: 3.8, end: 7.6, viTags: ['hành động nhanh', 'neon'], motion: 0.78, brightness: 0.44, summary: 'Cảnh 2: Cao tốc hành động', keyframeTime: 5.5 },
      { id: 'sh3', index: 3, start: 7.6, end: 11.8, viTags: ['căng thẳng', 'cao trào'], motion: 0.64, brightness: 0.36, summary: 'Cảnh 3: Cao trào dồn nhịp', keyframeTime: 9.7 },
      { id: 'sh4', index: 4, start: 11.8, end: 15.0, viTags: ['tiêu đề / logo'], motion: 0.1, brightness: 0.31, summary: 'Cảnh 4: Logo kết', keyframeTime: 13.2 },
    ],
    filmstrip,
    dominantViTags: ['ban đêm', 'hành động nhanh', 'tiêu đề / logo'],
    overviewSummary: '4 cảnh quay · 3 điểm cắt · 1 cảnh tiêu đề/logo',
  };

  const stack: StackLane[] = [
    {
      id: 'ln1',
      itemID: 'my:3',
      offset: 0,
      volume: 0.46,
      muted: false,
      length: 15.0,
      fadeIn: 1.2,
      fadeOut: 2.0,
      note: '[Kho SFX Dựng Phim PC] Lớp không gian đêm đô thị phủ suốt 4 cảnh video.',
    },
    {
      id: 'ln2',
      itemID: 'm1',
      offset: 0,
      volume: 0.56,
      muted: false,
      length: 14.8,
      fadeIn: 1.5,
      fadeOut: 2.2,
      note: 'Drone trầm tông Am giữ nền điện ảnh xuyên suốt.',
    },
    {
      id: 'ln3',
      itemID: 'my:1',
      offset: 2.95,
      volume: 0.82,
      muted: false,
      length: 2.0,
      fadeIn: 0.08,
      fadeOut: 0.5,
      note: '[Kho SFX Dựng Phim PC] Hyper Whoosh lướt đúng điểm cắt cảnh 0:03.8.',
    },
    {
      id: 'ln4',
      itemID: 'm2',
      offset: 3.8,
      volume: 0.76,
      muted: false,
      length: 8.0,
      fadeIn: 0.2,
      fadeOut: 0.8,
      note: 'Nhịp Cyber Action 120 BPM đẩy năng lượng Cảnh 2 & Cảnh 3.',
    },
    {
      id: 'ln5',
      itemID: 'm4',
      offset: 8.0,
      volume: 0.85,
      muted: false,
      length: 3.8,
      fadeIn: 0.6,
      fadeOut: null,
      note: 'Riser kéo căng 3.8s dâng đỉnh trúng khung hình Logo 0:11.8.',
    },
    {
      id: 'ln6',
      itemID: 'my:2',
      offset: 11.8,
      volume: 0.94,
      muted: false,
      length: 3.1,
      fadeIn: null,
      fadeOut: 1.0,
      note: '[Kho SFX Dựng Phim PC] Titan Boom nổ đúng khung hình hiện Logo TNDP x FCXPVN.',
    },
  ];

  const arrangement: Arrangement = {
    id: 'arr_demo',
    title: 'SFX Video · Trailer_TNDP_FCXPVN_4K',
    summary: 'Đã nhận dạng 4 cảnh quay · 3 điểm cắt · 1 cảnh tiêu đề/logo và đặt 6 lớp SFX + Nhạc nền khớp khung hình (tông A Minor · 120 BPM).',
    key: { root: 9, mode: 'minor' },
    bpm: 120,
    duration: 15.0,
    sections: analysis.shots.map((s) => ({
      id: s.id,
      name: `Cảnh ${s.index}`,
      start: s.start,
      end: s.end,
      energy: Math.min(1, 0.3 + s.motion * 0.7),
      description: s.viTags.join(', '),
    })),
    lanes: stack,
    engine: 'ChatGPT Vision · gpt-5-mini',
    prompt: 'Nhấn mạnh whoosh chuyển cảnh và boom hiện logo cuối',
  };

  const syntheticPeaks = new Map<string, number[]>();
  items.forEach((it, idx) => {
    const arr = Array.from({ length: 140 }, (_, b) => {
      const x = b / 140;
      if (it.category.includes('Riser')) return Math.min(1, 0.08 + Math.pow(x, 2.2) * 0.92);
      if (it.isOneShot) return Math.min(1, Math.exp(-x * 4.2) * (0.75 + 0.25 * Math.sin(b * 1.7)) + 0.06);
      return Math.min(1, 0.28 + 0.45 * Math.abs(Math.sin(b * 0.28 + idx)) + 0.2 * Math.abs(Math.cos(b * 0.8)));
    });
    syntheticPeaks.set(it.id, arr);
  });

  return {
    items,
    personalRoots: ['D:\\KhoSFX\\Kho SFX Dựng Phim PC'],
    analysis,
    heroFrameUrl,
    stack,
    arrangement,
    syntheticPeaks,
  };
}
