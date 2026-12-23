export type RecapTemplateId =
  | 'cinematic-recap'
  | 'polaroid-grid'
  | 'film-strip'
  | 'bento-notion'
  | 'magazine-cover'
  | 'split-duo'
  | 'spotify-wrapped'
  | 'apple-memory'
  | 'vhs-camcorder'
  | 'a24-cinema'
  | 'scrapbook-tape'
  | 'moment-memories'
  | 'calendar-12';

export type AspectRatio = '9:16' | '16:9';

export interface PhotoItem {
  id: string;
  file: File;
  url: string;
  name: string;
  date: Date;
  month: number; // 0-11
  year: number;
  width: number;
  height: number;
  score: number;
  selected: boolean;
  camera?: string;
  isBankSlip?: boolean;
}

export interface AudioAnalysis {
  bpm: number;
  duration: number;
  beatTimes: number[];
  energyCurve: number[]; // 50 samples per second (0.0 - 1.0)
  sampleRateHz: number;
  recommendedSecondsPerPhoto: number;
  audioBuffer: AudioBuffer;
}

export interface RecapConfig {
  year: number;
  title: string;
  subtitle: string;
  enabledTemplates: RecapTemplateId[];
  aspectRatio: AspectRatio;
  secondsPerPhoto: number;
  showCaptions: boolean;
  beatSyncEnabled: boolean;
  musicUrl?: string;
  musicName?: string;
}

export interface TemplateMeta {
  id: RecapTemplateId;
  name: string;
  badge: string;
  description: string;
  accent: string;
}

export const TEMPLATES: TemplateMeta[] = [
  {
    id: 'cinematic-recap',
    name: 'Cinematic 2026 Recap',
    badge: 'Editorial Serif',
    description: 'Full-bleed Ken Burns zoom with classic serif title overlay.',
    accent: '#c77d58',
  },
  {
    id: 'polaroid-grid',
    name: 'Polaroid Grid Collage',
    badge: 'Fun & Scrapbook',
    description: 'Dark grid backdrop with tilted Polaroid frames dropping in.',
    accent: '#191919',
  },
  {
    id: 'film-strip',
    name: '35mm Film Strip',
    badge: 'Retro Analog',
    description: 'Classic analog film perforations with warm frame borders.',
    accent: '#d97706',
  },
  {
    id: 'bento-notion',
    name: 'Notion Bento Board',
    badge: 'Clean Workspace',
    description: 'Notion-style card layout with month tags and clean typography.',
    accent: '#2383e2',
  },
  {
    id: 'magazine-cover',
    name: 'Editorial Magazine',
    badge: 'Vogue / Kinfolk',
    description: 'Clean editorial cover frame with serif issue number & date.',
    accent: '#1f2937',
  },
  {
    id: 'split-duo',
    name: 'Split-Screen Duo',
    badge: 'Dual Frame',
    description: 'Pairs two consecutive memories side-by-side in one frame.',
    accent: '#0f766e',
  },
  {
    id: 'spotify-wrapped',
    name: 'Wrapped Gradient',
    badge: 'Bold & Vibrant',
    description: 'Energetic gradient backdrop with bold modern typography.',
    accent: '#7c3aed',
  },
  {
    id: 'apple-memory',
    name: 'Apple Glass Memory',
    badge: 'Keynote Glass',
    description: 'Floating frosted glass card with ambient glow & smooth motion.',
    accent: '#0071e3',
  },
  {
    id: 'vhs-camcorder',
    name: '90s VHS Camcorder',
    badge: 'Retro Handycam',
    description: 'Authentic CRT scanlines with blinking PLAY & vintage timecode.',
    accent: '#16a34a',
  },
  {
    id: 'a24-cinema',
    name: 'A24 Letterbox Film',
    badge: 'Prestige Cinema',
    description: 'Anamorphic widescreen bars with minimalist film credits.',
    accent: '#18181b',
  },
  {
    id: 'scrapbook-tape',
    name: 'Washi Tape Journal',
    badge: 'Cozy Scrapbook',
    description: 'Warm paper canvas with masking tape corners & handwritten notes.',
    accent: '#d97706',
  },
  {
    id: 'moment-memories',
    name: 'Moment Become Memories',
    badge: 'Travel & Aesthetic',
    description: 'Script + bold sans typography with smooth crossfades.',
    accent: '#3b6e8c',
  },
  {
    id: 'calendar-12',
    name: '12-Month Calendar',
    badge: 'Year-in-Review',
    description: 'January to December Polaroid cards with handwritten month tags.',
    accent: '#2f3437',
  },
];

export const MONTH_NAMES = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
];
