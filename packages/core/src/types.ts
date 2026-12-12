export type AgentType = 'antigravity' | 'codex' | 'workbuddy';

export type ArtifactCategory =
  | 'image'
  | 'document'
  | 'data'
  | 'citation'
  | 'code'
  | 'other';

export type ArtifactStatus = 'none' | 'final' | 'candidate' | 'deprecated';

export type ArtifactRole = 'deliverable' | 'support' | 'reference' | 'process' | 'unknown';

export type ArtifactActivity = 'generated' | 'modified' | 'acquired' | 'copied' | 'viewed' | 'unknown';

export type ArtifactOrigin = 'ai' | 'user' | 'external' | 'unknown';

export type ExtractionTier =
  | 'tier0_manifest'
  | 'tier1_explicit'
  | 'tier2_tool_ref'
  | 'tier3_command'
  | 'tier4_timewindow'
  | 'tier_doc_backfill';

export type ArtifactEventType =
  | 'created'
  | 'modified'
  | 'generated_image'
  | 'viewed'
  | 'referenced'
  | 'deleted'
  | 'command_output';

export type TreeMode = 'agent' | 'project' | 'collection';

export interface ProjectRecord {
  id: string;
  agentType: AgentType;
  externalId: string;
  name: string;
  rootPath: string;
  unifiedKey: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SessionRecord {
  id: string;
  agentType: AgentType;
  externalId: string;
  projectId: string | null;
  parentSessionId: string | null;
  title: string;
  preview: string;
  cwd: string;
  model: string;
  archived: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ArtifactRecord {
  id: string;
  canonicalPath: string;
  fileName: string;
  ext: string;
  category: ArtifactCategory;
  mimeType: string;
  fileSize: number;
  mtimeMs: number;
  existsOnDisk: boolean;
  contentHash: string;
  statusFlag: ArtifactStatus;
  userNote: string;
  role: ArtifactRole;
  userRoleOverride: ArtifactRole | '';
  reasonCodes: string[];
  groupId: string;
  purpose: string;
  origin: ArtifactOrigin;
  firstSeenMs: number;
  lastSeenMs: number;
}

export interface ArtifactEventRecord {
  id: string;
  artifactId: string;
  sessionId: string;
  agentType: AgentType;
  eventType: ArtifactEventType;
  extractionTier: ExtractionTier;
  confidence: number;
  activity?: ArtifactActivity;
  eventRole?: ArtifactRole | '';
  reasonCode?: string;
  promptSnippet: string;
  agentSummary: string;
  commandSnippet: string;
  occurredAtMs: number;
  batchId?: string;
  turnId?: string;
  deliveryFileStamp?: string;
}

export interface DeliveryBatchRecord {
  id: string;
  source: 'manifest' | 'codex_reply';
  title: string;
  generatedAtMs: number;
  manifestPath?: string;
  claimedThreadId?: string;
}

export interface DeliveryBatchDTO extends DeliveryBatchRecord {
  agentType: AgentType;
  projectName: string;
  sessionId: string | null;
  sessionTitle: string;
  canOpenChat: boolean;
  files: Array<{ artifact: ArtifactRecord; role: ArtifactRole; purpose: string; changedSinceIndexed: boolean }>;
}

export interface ArtifactLineageRecord {
  sourceArtifactId: string;
  targetArtifactId: string;
  sessionId: string;
  relationType: 'derived_from' | 'co_produced' | 'script_output';
}

export interface CollectionRecord {
  id: string;
  name: string;
  description: string;
  color: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CollectionNodeRecord {
  id: string;
  collectionId: string;
  parentNodeId: string | null;
  name: string;
  sortOrder: number;
}

export interface CollectionItemRecord {
  id: string;
  collectionId: string;
  nodeId: string | null;
  itemType: 'artifact' | 'session';
  refId: string;
  customLabel: string;
  note: string;
  sortOrder: number;
  createdAtMs: number;
}

export interface ArtifactWithContext extends ArtifactRecord {
  agents: AgentType[];
  sessionCount: number;
  latestEventType: ArtifactEventType | null;
  latestConfidence: number;
  latestPrompt: string;
  latestSessionId: string | null;
  latestSessionTitle: string;
  latestOccurredAtMs: number;
}

export interface TreeFilterOptions {
  mode: TreeMode;
  agentFilter?: AgentType | 'all';
  enabledAgents?: AgentType[];
  categoryGroup?: 'deliverables' | 'all' | ArtifactCategory;
  categories?: ArtifactCategory[];
  roles?: ArtifactRole[];
  statusFilter?: 'all' | ArtifactStatus | 'missing';
  collectionId?: string;
  producedOnly?: boolean;
  minConfidence?: number;
  search?: string;
  limitSessionsPerProject?: number;
}

export interface TreeNodeDTO {
  id: string;
  nodeType: 'root' | 'agent' | 'project' | 'session' | 'collection' | 'folder' | 'artifact' | 'overflow';
  label: string;
  subtitle?: string;
  agentType?: AgentType;
  agents?: AgentType[];
  refId?: string;
  overflow?: {
    kind: 'session_artifacts' | 'project_sessions' | 'unified_project_sessions';
    refId: string;
    offset: number;
    remaining: number;
    agentType?: AgentType;
  };
  artifact?: ArtifactWithContext;
  session?: SessionRecord & { artifactCount: number; deliverableCount: number; canOpenChat: boolean };
  project?: {
    key: string;
    name: string;
    rootPath: string;
    agents: AgentType[];
    sessionCount: number;
    artifactCount: number;
    deliverableCount: number;
    updatedAtMs: number;
  };
  stats?: {
    sessions?: number;
    artifacts?: number;
    deliverables?: number;
  };
  children: TreeNodeDTO[];
}

export type BranchKind =
  | 'root'
  | 'agent'
  | 'project'
  | 'unified_project'
  | 'session'
  | 'collection'
  | 'folder';

export interface BranchArtifactsQueryOptions extends TreeFilterOptions {
  branchKind: BranchKind;
  branchRefId?: string;
  branchAgentType?: AgentType;
  branchCollectionId?: string;
  sortBy?: 'time' | 'name' | 'size';
  sortDir?: 'asc' | 'desc';
  mergeMultiFormat?: boolean;
  offset?: number;
  limit?: number;
  ensureArtifactId?: string;
}

export interface BranchArtifactGroupDTO {
  key: string;
  primary: ArtifactWithContext;
  variants: ArtifactWithContext[];
}

export interface BranchArtifactsPageDTO {
  items: ArtifactWithContext[];
  groups: BranchArtifactGroupDTO[];
  totalArtifacts: number;
  totalGroups: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface TreeOverflowRequest {
  kind: 'session_artifacts' | 'project_sessions' | 'unified_project_sessions';
  refId: string;
  offset: number;
  limit?: number;
  agentType?: AgentType;
  filter: TreeFilterOptions;
}

export interface TreeOverflowResultDTO {
  nodes: TreeNodeDTO[];
  nextOffset: number;
  remaining: number;
  overflowNode: TreeNodeDTO | null;
}

export interface ExportArtifactBundleItem {
  artifact: ArtifactRecord;
  events: Array<{
    agentType: AgentType;
    projectName: string;
    sessionTitle: string;
    occurredAtMs: number;
    promptSnippet: string;
    commandSnippet: string;
  }>;
}

export interface ProvenanceEventDetail {
  id: string;
  eventType: ArtifactEventType;
  extractionTier: ExtractionTier;
  confidence: number;
  activity: ArtifactActivity;
  eventRole: ArtifactRole | '';
  reasonCode: string;
  promptSnippet: string;
  agentSummary: string;
  commandSnippet: string;
  occurredAtMs: number;
  agentType: AgentType;
  sessionId: string;
  sessionTitle: string;
  sessionCwd: string;
  projectName: string;
  canOpenChat: boolean;
  turnId: string;
}

export interface ArtifactVersionCandidateDTO {
  artifact: ArtifactRecord;
  versionLabel: string;
  matchReason: string;
  score: number;
  sameDir: boolean;
}

export interface ArtifactProvenanceDTO {
  artifact: ArtifactRecord;
  currentVersionLabel: string;
  events: ProvenanceEventDetail[];
  upstream: ArtifactRecord[];
  downstream: ArtifactRecord[];
  siblings: ArtifactRecord[];
  sameGroupFormats: ArtifactRecord[];
  sameSessionFiles: ArtifactRecord[];
  sameDirFiles: ArtifactRecord[];
  versionCandidates: ArtifactVersionCandidateDTO[];
  collections: Array<{
    collectionId: string;
    collectionName: string;
    nodeId: string | null;
    nodeName: string | null;
    itemId: string;
  }>;
}

export interface SearchArtifactsOptions {
  limit?: number;
  categories?: ArtifactCategory[];
  roles?: ArtifactRole[];
  agentFilter?: AgentType | 'all';
  enabledAgents?: AgentType[];
  producedOnly?: boolean;
}

export interface SearchResultDTO {
  artifact: ArtifactWithContext;
  snippet: string;
  matchedIn: 'filename' | 'path' | 'prompt' | 'session' | 'note';
}

export interface SyncProgressEvent {
  phase: 'starting' | 'scanning' | 'completed' | 'error';
  agentType?: AgentType;
  message: string;
  processed?: number;
  total?: number;
  hasChanges?: boolean;
  stats?: Record<AgentType, AgentSyncStats>;
  failedAgents?: Array<{ agentType: AgentType; error: string; errorCount?: number }>;
}

export interface AgentSyncStats {
  agentType: AgentType;
  available: boolean;
  projectsIndexed: number;
  sessionsIndexed: number;
  artifactsIndexed: number;
  eventsIndexed: number;
  durationMs: number;
  error?: string;
  errorCount?: number;
  scannedSessions?: number;
}

export interface OverviewStatsDTO {
  totalProjects: number;
  totalSessions: number;
  totalArtifacts: number;
  deliverableArtifacts: number;
  finalArtifacts: number;
  missingArtifacts: number;
  byRole: Record<ArtifactRole, number>;
  byAgent: Record<AgentType, { sessions: number; artifacts: number; deliverables: number }>;
  lastSyncMs: number | null;
}

export interface RelocateCandidateDTO {
  path: string;
  fileSize: number;
  mtimeMs: number;
  hashMatched: boolean;
}

export interface ExportRequestDTO {
  collectionId: string;
  targetDir: string;
  mode: 'copy' | 'hardlink';
  onlyFinal?: boolean;
  includeManifest?: boolean;
  includePrivateProvenance?: boolean;
}

export interface ExportResultDTO {
  exportRoot: string;
  exportedFiles: number;
  skippedMissing: number;
  manifestMarkdownPath: string;
  manifestJsonPath: string;
  errors: string[];
}
