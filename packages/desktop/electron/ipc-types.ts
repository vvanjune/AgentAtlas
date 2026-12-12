import type {
  AgentSyncStats,
  AgentType,
  ArtifactProvenanceDTO,
  ArtifactRecord,
  ArtifactRole,
  ArtifactStatus,
  ArtifactWithContext,
  BranchArtifactsPageDTO,
  BranchArtifactsQueryOptions,
  CollectionItemRecord,
  CollectionNodeRecord,
  CollectionRecord,
  DeliveryBatchDTO,
  ExportRequestDTO,
  ExportResultDTO,
  OverviewStatsDTO,
  RelocateCandidateDTO,
  SearchArtifactsOptions,
  SearchResultDTO,
  SyncProgressEvent,
  TreeFilterOptions,
  TreeMode,
  TreeNodeDTO,
  TreeOverflowRequest,
  TreeOverflowResultDTO,
} from '@agent-atlas/core';

export type ThemePreference = 'dark' | 'light' | 'system';

export interface AtlasSettings {
  enabledAgents: AgentType[];
  autoSyncOnStartup: boolean;
  backgroundWatchEnabled: boolean;
  watchDebounceSec: number;
  theme: ThemePreference;
  defaultLayoutView: 'canvas' | 'gallery' | 'deliveries';
  defaultTreeMode: TreeMode;
  defaultMergeMultiFormat: boolean;
  autoRevealOutlineSession: boolean;
  limitSessionsPerProject: number;
}

export interface CacheStatsDTO {
  atlasDir: string;
  dbSizeBytes: number;
  thumbCount: number;
  thumbSizeBytes: number;
}

export interface TextPreviewDTO {
  kind: 'text' | 'csv' | 'binary';
  content?: string;
  rows?: string[][];
  truncated?: boolean;
  encoding?: string;
  sizeBytes: number;
}

export interface AtlasDesktopApi {
  readonly platform: NodeJS.Platform;
  getOverviewStats: (enabledAgents?: AgentType[]) => Promise<OverviewStatsDTO>;
  detectAgents: () => Promise<Record<AgentType, { available: boolean; dataDir: string; reason?: string }>>;
  syncAll: (options?: { agents?: AgentType[]; forceFull?: boolean }) => Promise<Record<AgentType, AgentSyncStats>>;
  onSyncProgress: (callback: (event: SyncProgressEvent) => void) => () => void;
  onMenuCommand: (callback: (command: string) => void) => () => void;

  // Settings & Cache maintenance
  getSettings: () => Promise<AtlasSettings>;
  updateSettings: (patch: Partial<AtlasSettings>) => Promise<AtlasSettings>;
  getCacheStats: () => Promise<CacheStatsDTO>;
  clearThumbCache: () => Promise<{ clearedCount: number; freedBytes: number }>;
  openAtlasDataDir: () => Promise<boolean>;

  getTree: (options: TreeFilterOptions) => Promise<TreeNodeDTO>;
  loadTreeOverflow: (req: TreeOverflowRequest) => Promise<TreeOverflowResultDTO>;
  queryBranchArtifacts: (options: BranchArtifactsQueryOptions) => Promise<BranchArtifactsPageDTO>;
  getArtifacts: (options?: {
    agentType?: AgentType;
    sessionId?: string;
    unifiedProjectKey?: string;
    categoryGroup?: TreeFilterOptions['categoryGroup'];
    statusFilter?: TreeFilterOptions['statusFilter'];
    minConfidence?: number;
    limit?: number;
  }) => Promise<ArtifactWithContext[]>;
  getProvenance: (artifactId: string) => Promise<ArtifactProvenanceDTO | null>;
  listDeliveryBatches: (options: {
    projectKey?: string; projectId?: string; enabledAgents?: AgentType[]; agentFilter?: AgentType | 'all';
  }) => Promise<DeliveryBatchDTO[]>;
  openOriginalChat: (sessionId: string) => Promise<boolean>;
  copyOriginalChatLink: (sessionId: string) => Promise<boolean>;
  updateArtifactMeta: (
    artifactId: string,
    patch: { statusFlag?: ArtifactStatus; userNote?: string; userRoleOverride?: ArtifactRole | ''; purpose?: string }
  ) => Promise<ArtifactRecord | null>;
  searchArtifacts: (query: string, limitOrOptions?: number | SearchArtifactsOptions) => Promise<SearchResultDTO[]>;

  // Native macOS file operations
  readTextPreview: (artifactId: string) => Promise<TextPreviewDTO>;
  revealInFinder: (artifactId: string) => Promise<boolean>;
  openFileExternally: (artifactId: string) => Promise<boolean>;
  quickLookFile: (artifactId: string) => Promise<boolean>;
  findRelocateCandidates: (artifactId: string) => Promise<RelocateCandidateDTO[]>;
  applyRelocatePath: (artifactId: string, newPath: string) => Promise<ArtifactRecord | null>;

  // Collections & Bundle export
  listCollections: () => Promise<CollectionRecord[]>;
  createCollection: (input: { name: string; description?: string; color?: string }) => Promise<CollectionRecord>;
  deleteCollection: (id: string) => Promise<void>;
  listCollectionNodes: (collectionId: string) => Promise<CollectionNodeRecord[]>;
  createCollectionNode: (input: {
    collectionId: string;
    parentNodeId?: string | null;
    name: string;
  }) => Promise<CollectionNodeRecord>;
  deleteCollectionNode: (nodeId: string) => Promise<void>;
  addCollectionItem: (input: {
    collectionId: string;
    nodeId?: string | null;
    itemType: 'artifact' | 'session';
    refId: string;
    customLabel?: string;
    note?: string;
  }) => Promise<CollectionItemRecord>;
  removeCollectionItem: (itemId: string) => Promise<void>;
  chooseExportDirectory: () => Promise<string | null>;
  exportCollection: (req: ExportRequestDTO) => Promise<ExportResultDTO>;
}
