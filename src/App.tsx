import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Calendar,
  Check,
  Download,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Pause,
  Play,
  Plus,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  MONTH_NAMES,
  TEMPLATES,
  type AudioAnalysis,
  type PhotoItem,
  type RecapConfig,
  type RecapTemplateId,
} from './types/recap';
import { autoCuratePhotos, scanPhotoFiles } from './utils/photoScanner';
import { renderRecapFrame, type LoadedFrame } from './utils/recapRenderer';
import { exportRecapVideo } from './utils/videoExporter';
import { analyzeAudioTrack, getBeatSyncedSlideState } from './utils/audioAnalyzer';
import {
  deleteProjectFromDB,
  listProjectsFromDB,
  loadProjectByIdFromDB,
  saveProjectByIdToDB,
  type ProjectSummary,
} from './utils/projectStorage';
import {
  deleteProjectFromTurso,
  isTursoConfigured,
  listProjectsFromTurso,
  loadProjectFromTurso,
  saveProjectToTurso,
} from './utils/tursoStorage';

const thumbCache = new Map<string, string>();

function ThumbnailImg({
  photo,
  height = 120,
}: {
  photo: PhotoItem;
  height?: number;
}) {
  const [src, setSrc] = useState<string>(() => thumbCache.get(photo.id) || '');

  useEffect(() => {
    if (src) return;
    let cancelled = false;
    (async () => {
      try {
        if (typeof createImageBitmap === 'function') {
          const bmp = await createImageBitmap(photo.file, {
            resizeWidth: 240,
            resizeQuality: 'low',
          });
          if (cancelled) {
            bmp.close();
            return;
          }
          const c = document.createElement('canvas');
          c.width = bmp.width;
          c.height = bmp.height;
          const ctx = c.getContext('2d');
          ctx?.drawImage(bmp, 0, 0);
          bmp.close();
          c.toBlob(
            (blob) => {
              if (!blob || cancelled) return;
              const tUrl = URL.createObjectURL(blob);
              thumbCache.set(photo.id, tUrl);
              setSrc(tUrl);
            },
            'image/jpeg',
            0.72
          );
          return;
        }
      } catch {
        // Fallback to full URL
      }
      if (!cancelled) setSrc(photo.url);
    })();
    return () => {
      cancelled = true;
    };
  }, [photo.id, photo.file, photo.url, src]);

  return (
    <img
      src={src || undefined}
      alt={photo.name}
      loading="lazy"
      decoding="async"
      style={{
        width: '100%',
        height,
        objectFit: 'cover',
        display: 'block',
        background: '#efefed',
      }}
    />
  );
}

type ActiveTab = 'studio' | 'library';

const DEFAULT_CONFIG: RecapConfig = {
  year: new Date().getFullYear(),
  title: 'My 2026 Recap',
  subtitle: 'A Year to Remember',
  enabledTemplates: [
    'cinematic-recap',
    'polaroid-grid',
    'film-strip',
    'bento-notion',
    'magazine-cover',
    'split-duo',
    'spotify-wrapped',
    'apple-memory',
    'vhs-camcorder',
    'a24-cinema',
    'scrapbook-tape',
    'moment-memories',
    'calendar-12',
  ],
  aspectRatio: '9:16',
  secondsPerPhoto: 2.2,
  showCaptions: true,
  beatSyncEnabled: true,
};

export function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('studio');
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });

  const [config, setConfig] = useState<RecapConfig>(DEFAULT_CONFIG);

  const [loadedFrames, setLoadedFrames] = useState<LoadedFrame[]>([]);
  const [audioAnalysis, setAudioAnalysis] = useState<AudioAnalysis | null>(null);
  const [analyzingAudio, setAnalyzingAudio] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [exportedVideoUrl, setExportedVideoUrl] = useState<string | null>(null);
  const [editingMonth, setEditingMonth] = useState<number | null>(null);
  const [showAllOtherInModal, setShowAllOtherInModal] = useState(false);
  const [musicFile, setMusicFile] = useState<File | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const hasLoadedProjectRef = useRef(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const selectedPhotos = useMemo(
    () =>
      photos
        .filter((p) => p.selected)
        .sort((a, b) => a.month - b.month || a.date.getTime() - b.date.getTime()),
    [photos]
  );
  const bankSlipCount = useMemo(
    () => photos.filter((p) => p.isBankSlip).length,
    [photos]
  );

  const totalDuration = Math.max(
    selectedPhotos.length * config.secondsPerPhoto,
    config.secondsPerPhoto
  );

  const activeTemplateId: RecapTemplateId = useMemo(() => {
    const active =
      config.enabledTemplates.length > 0 ? config.enabledTemplates : ['polaroid-grid' as RecapTemplateId];
    const count = Math.max(loadedFrames.length, 1);
    const { currentIdx } = getBeatSyncedSlideState(
      count,
      config.secondsPerPhoto,
      currentTime,
      audioAnalysis,
      config.beatSyncEnabled
    );
    const segmentSize = Math.max(1, Math.ceil(count / active.length));
    const idx = Math.min(Math.floor(currentIdx / segmentSize), active.length - 1);
    return active[idx];
  }, [
    config.enabledTemplates,
    config.secondsPerPhoto,
    config.beatSyncEnabled,
    currentTime,
    loadedFrames.length,
    audioAnalysis,
  ]);

  const activeTemplateMeta = useMemo(
    () => TEMPLATES.find((t) => t.id === activeTemplateId),
    [activeTemplateId]
  );

  // Load project list on mount (Turso Cloud + IndexedDB fallback)
  useEffect(() => {
    const loadList = async () => {
      if (isTursoConfigured()) {
        try {
          const cloud = await listProjectsFromTurso();
          if (cloud.length > 0) {
            setProjects(cloud);
            return;
          }
        } catch {
          // Fallback to local IndexedDB
        }
      }
      const local = await listProjectsFromDB().catch(() => []);
      setProjects(local);
    };
    loadList();
  }, []);

  // Auto-save active project to IndexedDB + Turso Cloud
  useEffect(() => {
    if (!currentProjectId || !hasLoadedProjectRef.current) return;
    setSaveStatus('saving');
    const timer = setTimeout(async () => {
      try {
        await saveProjectByIdToDB(currentProjectId, config, photos, musicFile);
        if (isTursoConfigured()) {
          await saveProjectToTurso(currentProjectId, config, photos);
          const cloud = await listProjectsFromTurso();
          setProjects(cloud);
        } else {
          const local = await listProjectsFromDB();
          setProjects(local);
        }
        setSaveStatus('saved');
      } catch {
        setSaveStatus('idle');
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [currentProjectId, config, photos, musicFile]);

  const handleCreateProject = async () => {
    const id = crypto.randomUUID();
    const freshConfig: RecapConfig = {
      ...DEFAULT_CONFIG,
      title: `My ${DEFAULT_CONFIG.year} Recap`,
    };
    hasLoadedProjectRef.current = false;
    setIsPlaying(false);
    setPhotos([]);
    setAudioAnalysis(null);
    setMusicFile(null);
    setExportedVideoUrl(null);
    setConfig(freshConfig);
    setCurrentProjectId(id);
    setActiveTab('studio');
    await saveProjectByIdToDB(id, freshConfig, [], null).catch(() => {});
    if (isTursoConfigured()) {
      await saveProjectToTurso(id, freshConfig, []).catch(() => {});
    }
    setProjects((prev) => [
      {
        id,
        title: freshConfig.title,
        subtitle: freshConfig.subtitle,
        year: freshConfig.year,
        photoCount: 0,
        selectedCount: 0,
        savedAt: Date.now(),
      },
      ...prev.filter((p) => p.id !== id),
    ]);
    hasLoadedProjectRef.current = true;
    setSaveStatus('saved');
  };

  const handleOpenProject = async (id: string) => {
    hasLoadedProjectRef.current = false;
    setIsPlaying(false);
    let loaded: {
      id: string;
      config: RecapConfig;
      photos: PhotoItem[];
      musicFile?: File;
    } | null = null;

    if (isTursoConfigured()) {
      loaded = await loadProjectFromTurso(id).catch(() => null);
    }
    if (!loaded) {
      loaded = await loadProjectByIdFromDB(id);
    }
    if (!loaded) return;
    setConfig(loaded.config);
    setPhotos(loaded.photos);
    setMusicFile(loaded.musicFile ?? null);
    setAudioAnalysis(null);
    setExportedVideoUrl(null);
    if (loaded.musicFile) {
      analyzeAudioTrack(loaded.musicFile)
        .then(setAudioAnalysis)
        .catch(() => {});
    }
    setCurrentProjectId(id);
    setActiveTab('studio');
    hasLoadedProjectRef.current = true;
    setSaveStatus('saved');
  };

  const handleDeleteProject = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteProjectFromDB(id).catch(() => {});
    if (isTursoConfigured()) {
      await deleteProjectFromTurso(id).catch(() => {});
    }
    setProjects((prev) => prev.filter((p) => p.id !== id));
    if (currentProjectId === id) {
      setCurrentProjectId(null);
      setPhotos([]);
      setAudioAnalysis(null);
      setMusicFile(null);
    }
  };

  // Preload HTMLImageElements for selected photos (cached to avoid re-decoding on toggle)
  useEffect(() => {
    let cancelled = false;
    async function loadImages() {
      const frames: LoadedFrame[] = [];
      for (const photo of selectedPhotos) {
        let img = imgCacheRef.current.get(photo.url);
        if (!img) {
          img = new Image();
          img.src = photo.url;
          await new Promise<void>((res) => {
            img!.onload = () => res();
            img!.onerror = () => res();
          });
          if (cancelled) return;
          imgCacheRef.current.set(photo.url, img);
        }
        frames.push({ photo, img });
      }
      setLoadedFrames(frames);
      setCurrentTime((prev) => (prev >= Math.max(frames.length * config.secondsPerPhoto, 1) ? 0 : prev));
    }
    loadImages();
    return () => {
      cancelled = true;
    };
  }, [selectedPhotos, config.secondsPerPhoto]);

  // Animation loop for preview
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setCurrentTime((prev) => {
        const next = prev + dt;
        if (next >= totalDuration) {
          if (audioRef.current) audioRef.current.currentTime = 0;
          return 0;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, totalDuration]);

  // Render current frame to preview canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderRecapFrame(
      ctx,
      canvas.width,
      canvas.height,
      loadedFrames,
      config,
      currentTime,
      audioAnalysis
    );
  }, [loadedFrames, config, currentTime, audioAnalysis]);

  // Keep HTMLAudioElement synced with preview Play/Pause
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !config.musicUrl) return;
    if (isPlaying) {
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 1;
      if (Math.abs(audio.currentTime - (currentTime % dur)) > 0.4) {
        audio.currentTime = currentTime % dur;
      }
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, config.musicUrl]);

  const handleMusicSelected = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    setAnalyzingAudio(true);
    if (config.musicUrl) URL.revokeObjectURL(config.musicUrl);
    const url = URL.createObjectURL(file);
    setMusicFile(file);
    try {
      const analysis = await analyzeAudioTrack(file);
      setAudioAnalysis(analysis);
      setConfig((c) => ({
        ...c,
        musicUrl: url,
        musicName: file.name,
        beatSyncEnabled: true,
        secondsPerPhoto: analysis.recommendedSecondsPerPhoto,
      }));
      setCurrentTime(0);
    } catch {
      setAudioAnalysis(null);
      setConfig((c) => ({
        ...c,
        musicUrl: url,
        musicName: file.name,
      }));
    } finally {
      setAnalyzingAudio(false);
    }
  };

  const handleRemoveMusic = () => {
    if (config.musicUrl) URL.revokeObjectURL(config.musicUrl);
    setMusicFile(null);
    setAudioAnalysis(null);
    setConfig((c) => ({
      ...c,
      musicUrl: undefined,
      musicName: undefined,
    }));
  };

  const handleBackToProjects = () => {
    setIsPlaying(false);
    setCurrentProjectId(null);
    listProjectsFromDB().then(setProjects).catch(() => {});
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setScanning(true);
    setScanProgress({ done: 0, total: fileList.length });
    try {
      const scanned = await scanPhotoFiles(fileList, (done, total) =>
        setScanProgress({ done, total })
      );
      const curated = autoCuratePhotos(scanned, config.year, 12);
      setPhotos(curated);
      setIsPlaying(true);
    } finally {
      setScanning(false);
    }
  };

  const handleAutoCurate = () => {
    setPhotos((prev) => autoCuratePhotos(prev, config.year, 12));
  };

  const togglePhotoSelection = (id: string) => {
    setPhotos((prev) =>
      prev.map((p) => (p.id === id ? { ...p, selected: !p.selected } : p))
    );
  };

  const selectPhotoForMonth = (monthIdx: number, photoId: string) => {
    setPhotos((prev) =>
      prev.map((p) => {
        if (p.id === photoId) {
          return { ...p, selected: true, month: monthIdx };
        }
        if (p.month === monthIdx && p.selected) {
          return { ...p, selected: false };
        }
        return p;
      })
    );
    setEditingMonth(null);
  };

  const clearMonthSelection = (monthIdx: number) => {
    setPhotos((prev) =>
      prev.map((p) => (p.month === monthIdx ? { ...p, selected: false } : p))
    );
    setEditingMonth(null);
  };

  const toggleTemplate = (id: RecapTemplateId) => {
    setConfig((c) => {
      const exists = c.enabledTemplates.includes(id);
      if (exists && c.enabledTemplates.length === 1) return c;
      const next = exists
        ? c.enabledTemplates.filter((t) => t !== id)
        : [...c.enabledTemplates, id];
      return { ...c, enabledTemplates: next };
    });
  };

  const handleExport = async () => {
    if (loadedFrames.length === 0 || exporting) return;
    setIsPlaying(false);
    setExporting(true);
    setExportPct(0);
    if (exportedVideoUrl) {
      URL.revokeObjectURL(exportedVideoUrl);
      setExportedVideoUrl(null);
    }
    try {
      const blob = await exportRecapVideo(
        loadedFrames,
        config,
        setExportPct,
        audioAnalysis
      );
      const url = URL.createObjectURL(blob);
      setExportedVideoUrl(url);
      const a = document.createElement('a');
      a.href = url;
      a.download = `recap-${config.year}-mix.webm`;
      a.click();
    } finally {
      setExporting(false);
    }
  };

  const previewWidth = config.aspectRatio === '9:16' ? 540 : 960;
  const previewHeight = config.aspectRatio === '9:16' ? 960 : 540;

  if (!currentProjectId) {
    return (
      <div className="app-shell">
        <aside className="sidebar">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '4px 10px 8px',
              fontWeight: 600,
              fontSize: 14,
              color: '#37352f',
            }}
          >
            <span
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                background: '#37352f',
                color: '#fff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
              }}
            >
              R
            </span>
            Recap Memories
          </div>
          <div style={{ padding: '8px 10px', fontSize: 12, color: '#787774' }}>
            All Projects ({projects.length})
          </div>
        </aside>

        <main className="main-content">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              marginBottom: 24,
            }}
          >
            <div>
              <div style={{ fontSize: 12, color: '#787774', marginBottom: 4 }}>
                Workspace / Projects
              </div>
              <h1 style={{ fontSize: 30, fontWeight: 700, margin: 0, color: '#37352f' }}>
                My Recap Projects
              </h1>
            </div>
            <button
              onClick={handleCreateProject}
              style={{
                padding: '10px 16px',
                borderRadius: 8,
                border: 'none',
                background: '#2383e2',
                color: '#ffffff',
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Plus size={16} />
              New Project
            </button>
          </div>

          {projects.length === 0 ? (
            <div
              style={{
                padding: '56px 24px',
                textAlign: 'center',
                border: '1px dashed #d3d3d0',
                borderRadius: 12,
                background: '#f7f7f5',
                color: '#787774',
              }}
            >
              <div style={{ fontSize: 16, fontWeight: 600, color: '#37352f', marginBottom: 6 }}>
                No recap projects yet
              </div>
              <div style={{ fontSize: 13, marginBottom: 18 }}>
                Create a new project to import your photos, pick styles, and export your memory video.
              </div>
              <button
                onClick={handleCreateProject}
                style={{
                  padding: '9px 16px',
                  borderRadius: 6,
                  border: 'none',
                  background: '#37352f',
                  color: '#ffffff',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Plus size={15} />
                Create Your First Project
              </button>
            </div>
          ) : (
            <div className="templates-grid">
              {projects.map((proj) => (
                <div
                  key={proj.id}
                  onClick={() => handleOpenProject(proj.id)}
                  style={{
                    padding: 16,
                    borderRadius: 10,
                    border: '1px solid #e9e9e7',
                    background: '#ffffff',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 8,
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16, color: '#37352f' }}>
                        {proj.title}
                      </div>
                      {proj.subtitle && (
                        <div style={{ fontSize: 12, color: '#787774', marginTop: 2 }}>
                          {proj.subtitle}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={(e) => handleDeleteProject(proj.id, e)}
                      title="Delete project"
                      style={{
                        padding: 6,
                        borderRadius: 6,
                        border: '1px solid #e9e9e7',
                        background: '#fff',
                        color: '#787774',
                        cursor: 'pointer',
                        display: 'inline-flex',
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12,
                      color: '#787774',
                      borderTop: '1px solid #f0f0ee',
                      paddingTop: 8,
                    }}
                  >
                    <span>
                      {proj.year} · {proj.selectedCount}/{proj.photoCount} photos
                    </span>
                    <span>{new Date(proj.savedAt).toLocaleDateString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {/* Notion-style Sidebar / Top Bar on Mobile */}
      <aside className="sidebar">
        <button
          onClick={handleBackToProjects}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 10px',
            marginBottom: 4,
            borderRadius: 6,
            border: '1px solid #e9e9e7',
            background: '#ffffff',
            color: '#37352f',
            fontSize: 12,
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          <ArrowLeft size={13} />
          All Projects
        </button>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '4px 10px 8px',
            fontWeight: 600,
            fontSize: 14,
            color: '#37352f',
          }}
        >
          <span
            style={{
              width: 24,
              height: 24,
              borderRadius: 6,
              background: '#37352f',
              color: '#fff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
            }}
          >
            R
          </span>
          Recap Memories
        </div>

        <div className="sidebar-nav">
          <button
            onClick={() => setActiveTab('studio')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 10px',
              borderRadius: 6,
              border: 'none',
              background: activeTab === 'studio' ? '#efefed' : 'transparent',
              color: '#37352f',
              fontWeight: activeTab === 'studio' ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <Film size={16} />
            Recap Studio
          </button>

          <button
            onClick={() => setActiveTab('library')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 10px',
              borderRadius: 6,
              border: 'none',
              background: activeTab === 'library' ? '#efefed' : 'transparent',
              color: '#37352f',
              fontWeight: activeTab === 'library' ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <ImageIcon size={16} />
            Photo Library ({photos.length})
          </button>
        </div>

        <div className="sidebar-meta">
          <div style={{ fontWeight: 600, color: '#37352f' }}>Year Settings</div>
          <label style={{ display: 'flex', gap: 8, justifyContent: 'space-between', alignItems: 'center' }}>
            Target Year
            <input
              type="number"
              value={config.year}
              onChange={(e) =>
                setConfig((c) => ({ ...c, year: Number(e.target.value) || 2026 }))
              }
              style={{
                width: 72,
                padding: '4px 6px',
                borderRadius: 4,
                border: '1px solid #d3d3d0',
                fontSize: 12,
              }}
            />
          </label>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between' }}>
            <span>Selected</span>
            <strong>{selectedPhotos.length} photos</strong>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginTop: 4,
            }}
          >
            <span style={{ color: saveStatus === 'saved' ? '#15803d' : '#787774' }}>
              {saveStatus === 'saving'
                ? 'Syncing...'
                : saveStatus === 'saved'
                ? isTursoConfigured()
                  ? '☁️ Turso Synced'
                  : '✓ Project Saved'
                : 'Not saved yet'}
            </span>
            {isTursoConfigured() && currentProjectId && (
              <button
                onClick={() => handleOpenProject(currentProjectId)}
                title="Pull latest changes from Turso Cloud"
                style={{
                  fontSize: 11,
                  padding: '2px 7px',
                  borderRadius: 4,
                  border: '1px solid #d3d3d0',
                  background: '#fff',
                  color: '#37352f',
                  cursor: 'pointer',
                }}
              >
                ↻ Sync
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Notion Workspace */}
      <main className="main-content">
        {/* Page Header */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, color: '#787774', marginBottom: 6 }}>
            Workspace / {config.year} / Memory Recap
          </div>
          <input
            className="page-title-input"
            value={config.title}
            onChange={(e) => setConfig((c) => ({ ...c, title: e.target.value }))}
          />
          <input
            value={config.subtitle}
            onChange={(e) => setConfig((c) => ({ ...c, subtitle: e.target.value }))}
            style={{
              fontSize: 15,
              border: 'none',
              outline: 'none',
              width: '100%',
              color: '#787774',
              background: 'transparent',
              marginTop: 4,
              padding: 0,
            }}
          />
        </div>

        {/* Notion Callout: Import Photos */}
        <div className="callout-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <FolderOpen size={20} color="#37352f" style={{ flexShrink: 0 }} />
            <div>
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                {scanning
                  ? `Scanning photos... (${scanProgress.done}/${scanProgress.total})`
                  : photos.length > 0
                  ? `${photos.length} photos loaded · ${selectedPhotos.length} auto-selected for ${config.year}${
                      bankSlipCount > 0 ? ` (${bankSlipCount} bank slips skipped)` : ''
                    }`
                  : 'Import photos from phone or computer'}
              </div>
              <div style={{ fontSize: 12, color: '#787774' }}>
                Supports JPG, PNG, WebP &amp; iPhone HEIC locally — nothing is uploaded.
              </div>
            </div>
          </div>

          <div className="callout-actions">
            <input
              ref={folderInputRef}
              type="file"
              webkitdirectory=""
              multiple
              accept="image/*,.heic,.heif"
              style={{ display: 'none' }}
              onChange={(e) => handleFilesSelected(e.target.files)}
            />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.heic,.heif"
              style={{ display: 'none' }}
              onChange={(e) => handleFilesSelected(e.target.files)}
            />
            <button
              onClick={() => folderInputRef.current?.click()}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid #d3d3d0',
                background: '#ffffff',
                color: '#37352f',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Choose Folder
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid #d3d3d0',
                background: '#ffffff',
                color: '#37352f',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Select Photos
            </button>
            {photos.length > 0 && (
              <button
                onClick={handleAutoCurate}
                style={{
                  padding: '8px 14px',
                  borderRadius: 6,
                  border: 'none',
                  background: '#37352f',
                  color: '#ffffff',
                  fontSize: 13,
                  fontWeight: 500,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Sparkles size={14} />
                Auto-Pick Best
              </button>
            )}
          </div>
        </div>

        {activeTab === 'studio' ? (
          <div className="studio-grid">
            {/* Left: Templates & Controls */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 24, minWidth: 0 }}>
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 12,
                  }}
                >
                  <h2 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>
                    1. Mix &amp; Match Styles ({config.enabledTemplates.length} selected)
                  </h2>
                  <button
                    onClick={() =>
                      setConfig((c) => ({
                        ...c,
                        enabledTemplates: TEMPLATES.map((t) => t.id),
                      }))
                    }
                    style={{
                      fontSize: 12,
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: '1px solid #e9e9e7',
                      background: '#fff',
                      color: '#37352f',
                      cursor: 'pointer',
                    }}
                  >
                    Select All
                  </button>
                </div>
                <div className="templates-grid">
                  {TEMPLATES.map((tpl) => {
                    const active = config.enabledTemplates.includes(tpl.id);
                    const isNowPlaying = loadedFrames.length > 0 && activeTemplateId === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        onClick={() => toggleTemplate(tpl.id)}
                        style={{
                          textAlign: 'left',
                          padding: '10px 12px',
                          borderRadius: 8,
                          border: isNowPlaying
                            ? '2px solid #16a34a'
                            : active
                            ? '1.5px solid #2383e2'
                            : '1px solid #e9e9e7',
                          background: isNowPlaying
                            ? '#f0fdf4'
                            : active
                            ? '#f4f8fd'
                            : '#ffffff',
                          cursor: 'pointer',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <span
                            style={{
                              fontWeight: 600,
                              fontSize: 13,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 7,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <span
                              style={{
                                width: 15,
                                height: 15,
                                borderRadius: 4,
                                flexShrink: 0,
                                border: active ? 'none' : '1.5px solid #c4c4c0',
                                background: active ? '#2383e2' : 'transparent',
                                color: '#fff',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {active && <Check size={11} />}
                            </span>
                            {tpl.name}
                          </span>
                          <span
                            style={{
                              fontSize: 10,
                              padding: '2px 6px',
                              borderRadius: 99,
                              flexShrink: 0,
                              background: isNowPlaying ? '#dcfce7' : '#efefed',
                              color: isNowPlaying ? '#15803d' : '#787774',
                              fontWeight: isNowPlaying ? 600 : 500,
                            }}
                          >
                            {isNowPlaying ? '● Playing' : tpl.badge}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Video Options */}
              <div
                style={{
                  border: '1px solid #e9e9e7',
                  borderRadius: 8,
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontWeight: 600,
                    fontSize: 14,
                  }}
                >
                  <Sliders size={15} />
                  2. Customize & Export
                </div>

                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: '#787774', width: 110 }}>Aspect Ratio</span>
                  {(['9:16', '16:9'] as const).map((ratio) => (
                    <button
                      key={ratio}
                      onClick={() => setConfig((c) => ({ ...c, aspectRatio: ratio }))}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 6,
                        border:
                          config.aspectRatio === ratio
                            ? '1px solid #37352f'
                            : '1px solid #e9e9e7',
                        background: config.aspectRatio === ratio ? '#37352f' : '#fff',
                        color: config.aspectRatio === ratio ? '#fff' : '#37352f',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      {ratio === '9:16' ? '9:16 Vertical (Reels/TikTok)' : '16:9 Landscape'}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: '#787774', width: 110 }}>
                    Speed ({config.secondsPerPhoto.toFixed(1)}s/photo)
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={4}
                    step={0.2}
                    value={config.secondsPerPhoto}
                    onChange={(e) =>
                      setConfig((c) => ({
                        ...c,
                        secondsPerPhoto: Number(e.target.value),
                      }))
                    }
                    style={{ flex: 1 }}
                  />
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={config.showCaptions}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, showCaptions: e.target.checked }))
                    }
                  />
                  Show month &amp; date captions
                </label>

                {/* Music & Auto Beat-Sync */}
                <div
                  style={{
                    borderTop: '1px solid #e9e9e7',
                    paddingTop: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      <Music size={14} />
                      Music &amp; Beat Sync
                    </span>

                    <input
                      ref={audioInputRef}
                      type="file"
                      accept="audio/*,.mp3,.m4a,.wav,.ogg,.aac"
                      style={{ display: 'none' }}
                      onChange={(e) => handleMusicSelected(e.target.files)}
                    />

                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        onClick={() => audioInputRef.current?.click()}
                        disabled={analyzingAudio}
                        style={{
                          padding: '6px 12px',
                          borderRadius: 6,
                          border: '1px solid #d3d3d0',
                          background: '#ffffff',
                          color: '#37352f',
                          fontSize: 12,
                          fontWeight: 500,
                          cursor: 'pointer',
                        }}
                      >
                        {analyzingAudio
                          ? 'Analyzing Beat...'
                          : config.musicName
                          ? 'Change Song'
                          : 'Choose Music (.mp3/.m4a)'}
                      </button>
                      {config.musicUrl && (
                        <button
                          onClick={handleRemoveMusic}
                          title="Remove music"
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            border: '1px solid #e9e9e7',
                            background: '#ffffff',
                            color: '#787774',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>

                  {config.musicName && (
                    <div
                      style={{
                        background: '#f7f7f5',
                        borderRadius: 6,
                        padding: '8px 10px',
                        fontSize: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <span
                          style={{
                            fontWeight: 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          🎵 {config.musicName}
                        </span>
                        {audioAnalysis && (
                          <span
                            style={{
                              padding: '2px 7px',
                              borderRadius: 99,
                              background: '#dcfce7',
                              color: '#15803d',
                              fontWeight: 600,
                              flexShrink: 0,
                            }}
                          >
                            {audioAnalysis.bpm} BPM · {audioAnalysis.beatTimes.length} beats
                          </span>
                        )}
                      </div>

                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          cursor: 'pointer',
                          color: '#37352f',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={config.beatSyncEnabled}
                          onChange={(e) =>
                            setConfig((c) => ({
                              ...c,
                              beatSyncEnabled: e.target.checked,
                            }))
                          }
                        />
                        Auto-sync photo cuts &amp; zoom pulse to music beat
                      </label>
                    </div>
                  )}

                  {config.musicUrl && (
                    <audio ref={audioRef} src={config.musicUrl} loop preload="auto" />
                  )}
                </div>

                <button
                  onClick={handleExport}
                  disabled={loadedFrames.length === 0 || exporting}
                  style={{
                    marginTop: 6,
                    padding: '10px 16px',
                    borderRadius: 6,
                    border: 'none',
                    background: loadedFrames.length === 0 ? '#d3d3d0' : '#2383e2',
                    color: '#ffffff',
                    fontWeight: 600,
                    fontSize: 14,
                    cursor: loadedFrames.length === 0 ? 'not-allowed' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                  }}
                >
                  <Download size={16} />
                  {exporting
                    ? `Exporting Video... ${exportPct}%`
                    : 'Export Recap Video (.webm)'}
                </button>

                {exportedVideoUrl && !exporting && (
                  <a
                    href={exportedVideoUrl}
                    download={`recap-${config.year}-mix.webm`}
                    style={{
                      fontSize: 12,
                      color: '#15803d',
                      background: '#dcfce7',
                      padding: '8px 12px',
                      borderRadius: 6,
                      textAlign: 'center',
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    ✓ Video Ready — Click to Download Again
                  </a>
                )}
              </div>

              {/* 3. Monthly Photo Lineup (Swap per month) */}
              {photos.length > 0 && (
                <div
                  style={{
                    border: '1px solid #e9e9e7',
                    borderRadius: 8,
                    padding: 16,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        fontWeight: 600,
                        fontSize: 14,
                      }}
                    >
                      <Calendar size={15} />
                      3. Photos by Month (Click any month to swap)
                    </div>
                    <span style={{ fontSize: 12, color: '#787774' }}>
                      {selectedPhotos.length} selected across the year
                    </span>
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))',
                      gap: 10,
                    }}
                  >
                    {MONTH_NAMES.map((mName, mIdx) => {
                      const chosen = selectedPhotos.find((p) => p.month === mIdx);
                      const monthTotal = photos.filter(
                        (p) => p.month === mIdx && !p.isBankSlip
                      ).length;

                      return (
                        <button
                          key={mName}
                          onClick={() => {
                            setShowAllOtherInModal(false);
                            setEditingMonth(mIdx);
                          }}
                          style={{
                            padding: 0,
                            borderRadius: 8,
                            border: chosen
                              ? '1.5px solid #2383e2'
                              : '1px dashed #d3d3d0',
                            background: '#f7f7f5',
                            overflow: 'hidden',
                            cursor: 'pointer',
                            textAlign: 'left',
                            position: 'relative',
                          }}
                        >
                          {chosen ? (
                            <img
                              src={chosen.url}
                              alt={mName}
                              style={{
                                width: '100%',
                                height: 96,
                                objectFit: 'cover',
                                display: 'block',
                              }}
                            />
                          ) : (
                            <div
                              style={{
                                height: 96,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 11,
                                color: '#9b9a97',
                                padding: 6,
                                textAlign: 'center',
                              }}
                            >
                              + Pick photo
                            </div>
                          )}
                          <div
                            style={{
                              padding: '5px 7px',
                              background: '#ffffff',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: 11,
                              fontWeight: 600,
                              color: '#37352f',
                            }}
                          >
                            <span>{mName.slice(0, 3)}</span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                fontSize: 10,
                                fontWeight: 500,
                                color: '#787774',
                              }}
                            >
                              <ArrowLeftRight size={10} />
                              {monthTotal}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Right: Live Canvas Preview */}
            <div className="preview-panel">
              <div
                style={{
                  width: '100%',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 12,
                }}
              >
                <span style={{ color: '#787774', fontWeight: 500 }}>Now Playing</span>
                <span
                  style={{
                    padding: '3px 10px',
                    borderRadius: 99,
                    background: '#ffffff',
                    border: '1px solid #e9e9e7',
                    color: '#37352f',
                    fontWeight: 600,
                  }}
                >
                  {loadedFrames.length > 0 && activeTemplateMeta
                    ? activeTemplateMeta.name
                    : 'No photos'}
                </span>
              </div>
              <canvas
                ref={canvasRef}
                width={previewWidth}
                height={previewHeight}
                style={{
                  width: '100%',
                  maxHeight: config.aspectRatio === '9:16' ? 520 : 300,
                  objectFit: 'contain',
                  borderRadius: 8,
                  background: '#0d0d0f',
                }}
              />

              <div
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <button
                  onClick={() => setIsPlaying((p) => !p)}
                  disabled={loadedFrames.length === 0}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 6,
                    border: '1px solid #d3d3d0',
                    background: '#ffffff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  {isPlaying ? <Pause size={15} /> : <Play size={15} />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={totalDuration}
                  step={0.05}
                  value={currentTime}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setIsPlaying(false);
                    setCurrentTime(next);
                    if (audioRef.current && audioRef.current.duration) {
                      audioRef.current.currentTime = next % audioRef.current.duration;
                    }
                  }}
                  style={{ flex: 1 }}
                />
                <span style={{ fontSize: 12, color: '#787774', minWidth: 52, textAlign: 'right' }}>
                  {currentTime.toFixed(1)}s
                </span>
              </div>
            </div>
          </div>
        ) : (
          /* Photo Library Tab */
          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 16,
              }}
            >
              <h2 style={{ fontSize: 16, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Calendar size={16} />
                Scanned Photos ({photos.length}) — Click to include/exclude
              </h2>
            </div>

            {photos.length === 0 ? (
              <div style={{ padding: 40, textAlign: 'center', color: '#787774', border: '1px dashed #d3d3d0', borderRadius: 8 }}>
                No photos loaded yet. Click "Choose Folder" above to scan your computer's photos.
              </div>
            ) : (
              <div className="library-grid">
                {photos.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => togglePhotoSelection(p.id)}
                    style={{
                      position: 'relative',
                      borderRadius: 8,
                      overflow: 'hidden',
                      border: p.selected ? '2px solid #2383e2' : '1px solid #e9e9e7',
                      cursor: 'pointer',
                      background: '#f7f7f5',
                    }}
                  >
                    <ThumbnailImg photo={p} height={150} />
                    {p.isBankSlip && (
                      <div
                        style={{
                          position: 'absolute',
                          top: 8,
                          left: 8,
                          padding: '2px 7px',
                          borderRadius: 99,
                          background: 'rgba(220, 38, 38, 0.88)',
                          color: '#fff',
                          fontSize: 10,
                          fontWeight: 600,
                        }}
                      >
                        Slip skipped
                      </div>
                    )}
                    {p.selected && (
                      <div
                        style={{
                          position: 'absolute',
                          top: 8,
                          right: 8,
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: '#2383e2',
                          color: '#fff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Check size={13} />
                      </div>
                    )}
                    <div
                      style={{
                        padding: '6px 8px',
                        fontSize: 11,
                        color: '#37352f',
                        display: 'flex',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span>{MONTH_NAMES[p.month].slice(0, 3)} {p.year}</span>
                      <span style={{ color: '#787774' }}>★ {p.score}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Month Photo Swap Modal */}
      {editingMonth !== null && (
        <div
          onClick={() => setEditingMonth(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 15, 15, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 50,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#ffffff',
              borderRadius: 12,
              width: '100%',
              maxWidth: 720,
              maxHeight: '85vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
            }}
          >
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid #e9e9e7',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>
                  Choose Photo for {MONTH_NAMES[editingMonth]} {config.year}
                </div>
                <div style={{ fontSize: 12, color: '#787774' }}>
                  Click any photo below to use it for {MONTH_NAMES[editingMonth]}.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button
                  onClick={() => clearMonthSelection(editingMonth)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 6,
                    border: '1px solid #e9e9e7',
                    background: '#fff',
                    color: '#787774',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  Skip Month
                </button>
                <button
                  onClick={() => setEditingMonth(null)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 6,
                    border: '1px solid #e9e9e7',
                    background: '#fff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {(() => {
                const sameMonthAll = photos.filter(
                  (p) => p.month === editingMonth && !p.isBankSlip
                );
                const selectedInMonth = sameMonthAll.filter((p) => p.selected);
                const unselectedInMonth = sameMonthAll.filter((p) => !p.selected);
                const otherPhotos = photos.filter(
                  (p) => p.month !== editingMonth && !p.isBankSlip
                );
                return (
                  <>
                    {/* Summary Bar */}
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 10,
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: '#f7f7f5',
                        border: '1px solid #e9e9e7',
                        fontSize: 12,
                        color: '#37352f',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span>
                        <strong>{MONTH_NAMES[editingMonth]}</strong>: {sameMonthAll.length} total ·{' '}
                        <strong style={{ color: '#2383e2' }}>{selectedInMonth.length} selected</strong> ·{' '}
                        {unselectedInMonth.length} remaining
                      </span>
                      <span style={{ color: '#787774' }}>
                        All year selected: <strong>{selectedPhotos.length}</strong> photos
                      </span>
                    </div>

                    {/* Stable single grid so clicking never unmounts/re-decodes <img> */}
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#37352f', marginBottom: 8 }}>
                        Photos in {MONTH_NAMES[editingMonth]} ({sameMonthAll.length}) — Click to select / unselect
                      </div>
                      {sameMonthAll.length === 0 ? (
                        <div style={{ fontSize: 12, color: '#787774', padding: '8px 0' }}>
                          No photos found in {MONTH_NAMES[editingMonth]} — you can pick from other months below.
                        </div>
                      ) : (
                        <div className="library-grid">
                          {sameMonthAll.map((p) => (
                            <button
                              key={p.id}
                              onClick={() => togglePhotoSelection(p.id)}
                              style={{
                                padding: 0,
                                borderRadius: 8,
                                overflow: 'hidden',
                                border: p.selected ? '2.5px solid #2383e2' : '1px solid #e9e9e7',
                                cursor: 'pointer',
                                position: 'relative',
                                background: '#f7f7f5',
                              }}
                            >
                              <ThumbnailImg photo={p} height={120} />
                              {p.selected && (
                                <span
                                  style={{
                                    position: 'absolute',
                                    top: 6,
                                    right: 6,
                                    width: 22,
                                    height: 22,
                                    borderRadius: '50%',
                                    background: '#2383e2',
                                    color: '#fff',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                  }}
                                >
                                  <Check size={13} />
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {otherPhotos.length > 0 && (
                      <div>
                        <button
                          onClick={() => setShowAllOtherInModal((v) => !v)}
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: '#37352f',
                            background: '#f7f7f5',
                            border: '1px solid #e9e9e7',
                            borderRadius: 6,
                            padding: '6px 12px',
                            cursor: 'pointer',
                            marginBottom: showAllOtherInModal ? 10 : 0,
                          }}
                        >
                          {showAllOtherInModal
                            ? `Hide Other Photos (${otherPhotos.length})`
                            : `Show Other Months' Photos (${otherPhotos.length})`}
                        </button>
                        {showAllOtherInModal && (
                          <div className="library-grid">
                            {otherPhotos.slice(0, 60).map((p) => (
                              <button
                                key={p.id}
                                onClick={() => selectPhotoForMonth(editingMonth, p.id)}
                                style={{
                                  padding: 0,
                                  borderRadius: 8,
                                  overflow: 'hidden',
                                  border: '1px solid #e9e9e7',
                                  cursor: 'pointer',
                                  position: 'relative',
                                  background: '#f7f7f5',
                                }}
                              >
                                <ThumbnailImg photo={p} height={120} />
                                <div style={{ padding: '4px 6px', fontSize: 10, color: '#787774', background: '#fff' }}>
                                  {MONTH_NAMES[p.month].slice(0, 3)} {p.year}
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
