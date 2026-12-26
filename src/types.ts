export type JobStatus = 'queued' | 'analyzing' | 'ready' | 'empty' | 'exporting' | 'exported' | 'failed' | 'quarantined' | 'trashed' | 'deleted' | 'removalpending';
export type RemovalMode = 'trash' | 'permanent';
export interface RemovalTarget { fileId: string; fingerprint: string }
export interface RemovalResult { snapshot: Snapshot; removedIds: string[]; failures: { fileId: string; message: string }[] }
export type ExportMode = 'fast' | 'exact';

export interface Settings {
  sourceDir: string;
  outputDir: string;
  sampleFps: number;
  confidence: number;
  preRoll: number;
  postRoll: number;
  mergeGap: number;
  stableSeconds: number;
  watchEnabled: boolean;
  watchIntervalSeconds: number;
  ffmpegPath: string | null;
  ffprobePath: string | null;
  exportMode: ExportMode;
  analysisWorkers: number;
}

export interface Segment { start: number; end: number; maxConfidence: number; observations: number }
export interface OutputClip {
  path: string; start: number; end: number; size: number; duration: number; verified: boolean;
  exportMode?: ExportMode; sourceStart?: number | null; sourceEnd?: number | null;
}
export interface FileJob {
  id: string; path: string; relativePath: string; name: string; size: number; modifiedAt: string;
  status: JobStatus; duration: number | null; fps: number | null; width: number | null; height: number | null;
  segments: Segment[]; analyzedFrames: number; totalFrames: number; analysisSeconds: number;
  processedAt: string | null; error: string | null; outputs: OutputClip[]; fingerprint: string;
}
export interface Activity { id: string; at: string; level: 'info' | 'success' | 'warning' | 'error'; message: string; fileId: string | null }
export interface SystemInfo {
  platform: string; architecture: string; ffmpegAvailable: boolean; ffprobeAvailable: boolean;
  detectorAvailable: boolean; ffmpegPath: string | null; ffprobePath: string | null;
  detectorPath: string | null; appDataDir: string;
}
export interface Stats {
  totalBytes: number; totalDuration: number; keepDuration: number; analyzedFiles: number;
  exportedFiles: number; exportedBytes: number; quarantinedBytes: number;
}
export interface Snapshot {
  settings: Settings; files: FileJob[]; activity: Activity[]; running: boolean; scanning: boolean;
  scanProgress: number; lastScanAt: string | null; system: SystemInfo; stats: Stats;
}
