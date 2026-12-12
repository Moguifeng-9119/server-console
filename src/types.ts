export type ProcState = 'R' | 'S' | 'D' | 'Z' | 'T';

export interface GpuProc {
  pid: number;
  name: string;
  memMb: number;
  user?: string;
}

export interface Gpu {
  index: number;
  uuid?: string;
  name: string;
  util: number;
  memUsed: number;
  memTotal: number;
  temp: number | null;
  power: number | null;
  fan: number | null;
  procs: GpuProc[];
  /** 驱动未上报的指标名（值是占位 0，不是真实读数） */
  unavailableMetrics?: string[];
  /** 本 GPU 数据的观测时间戳（GPU 通道独立采集时与服务器级 collectedAt 不同） */
  observedAt?: number;
}

export interface ProcessItem {
  pid: number;
  user: string;
  cpu: number;
  mem: number;
  rssMb: number;
  state: ProcState;
  started: string;
  command: string;
  gpu: number | null;
  gpuIndices?: number[];
}

export interface HistoryPoint { at: number; value: number | null }
export interface HistoryQuery {
  serverId: string; device: string; metric: string; rangeMs: number; end?: number;
}
export interface HistoryResult {
  start: number; end: number; stepMs: number; retentionDays: number; rawHours: number;
  points: Array<HistoryPoint & { min: number | null; max: number | null; coveredMs: number; gap: boolean }>;
  devices: Array<{ device: string; label: string; metric: string }>;
}
export interface AlertRecord { id: string; serverId: string; serverName: string; type: string; createdAt: number; resolvedAt?: number }
export interface CredentialInfo { encryptionAvailable: boolean; backend: string; mode: 'encrypted' | 'session'; migrationError?: string; keychainLocked?: boolean }

export type ServerStatus = 'online' | 'offline' | 'auth' | 'timeout';

export interface Server {
  id: string;
  name: string;
  host: string;
  status: ServerStatus;
  group?: string;
  gpus: Gpu[];
  processes: ProcessItem[];
  gpuProcessesAvailable?: boolean;
  history: number[];
  cpuCores: number;
  cpuUsage: number | null;
  collectedAt?: number;
  loadAvg: [number, number, number];
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  swapTotal: number;
  laneTimestamps?: Partial<Record<string, number>>;
  monitoring?: { effectiveIntervalMs?: number; desiredIntervalMs?: number; mode?: string; reason?: string; [key: string]: unknown };
}

export interface ServerConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'key' | 'agent';
  keyPath?: string;
  group?: string; // 分组（侧栏分区显示）
  proxyJump?: string; // 跳板机 [user@]host[:port]
  agentPath?: string; // 自定义 ssh-agent 路径（authType=agent 时可选）
  compress?: boolean; // SSH 通道压缩（慢链路）
}

export interface SnapshotPayload {
  id: string;
  status: ServerStatus;
  error: string;
  gpus: Gpu[];
  processes: ProcessItem[];
  gpuProcessesAvailable?: boolean;
  cpuCores: number;
  cpuUsage: number | null;
  collectedAt?: number;
  loadAvg: [number, number, number];
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  swapTotal: number;
  /** 分通道采集时间戳（分层调度下 GPU/系统/进程独立采集，各自有独立新鲜度） */
  laneTimestamps?: Partial<Record<string, number | undefined>>;
  /** 最近一次采集的通道名（gpu / system / processes…） */
  lastLane?: string;
  /** 监控调度状态（分层调度与自适应速率的运行时信息） */
  monitoring?: { effectiveIntervalMs?: number; lane?: string; [key: string]: unknown };
}

export interface AuditEntry {
  id: number;
  time: string;
  server: string;
  action: string;
  target: string;
  result: 'ok' | 'failed';
}

export interface Toast {
  id: number;
  level: 'info' | 'warn' | 'error';
  title: string;
  detail?: string;
}

// ============ 文件管理 / SFTP ============
export type FileKind = 'dir' | 'file' | 'link';

export interface FileEntry {
  name: string;
  type: FileKind;
  size: number;
  mtime: number;
  rights?: string;
  mode?: number;
  path?: string; // 本地条目：绝对路径
  linkToDir?: boolean; // 远程符号链接且指向目录
  longname?: string;
}

export interface DirListing {
  path: string;
  parent?: string;
  entries: FileEntry[];
}

export type TransferStatus = 'queued' | 'running' | 'paused' | 'done' | 'error' | 'canceled';
export type TransferKind = 'upload' | 'download' | 'relay';

export interface TransferFileTick {
  name: string;
  at: number;
}

export interface TransferItem {
  id: string;
  kind: TransferKind;
  name: string;
  size: number;
  transferred: number;
  status: TransferStatus;
  speed: number;
  error?: string;
  groupId?: string;
  filesTotal?: number; // 目录任务：发现的文件总数（边遍历边增长）
  filesDone?: number; // 目录任务：已完成文件数
  recentFiles?: TransferFileTick[]; // 最近传输的文件流（环形，仅实时）
  srcPath?: string; // 完整源路径（含服务器名）
  dstPath?: string; // 完整目标路径（含服务器名）
  direct?: boolean; // 服务器互传是否走"服务器直传"（数据不过本机）
  directMode?: string; // 直传实际采用的方式：rsync / tar / scp
  directNote?: string; // 直传能力探测与回退诊断信息
  waitConflict?: boolean; // 排队中且同目标任务正在传输（互斥保护，避免交错写入）
  serverName?: string;
  peerName?: string;
  startedAt?: number;
  finishedAt?: number;
  verification?: 'not-requested' | 'verified' | 'unavailable' | 'failed';
  resumable?: boolean;
  persistenceError?: string;
  recoveryReason?: 'legacy-missing-inputs';
  resumeCheck?: { bytes: number; total: number; files: number };
  stagedCount?: number;
  legacyStaging?: boolean;
}

export interface SshKeyCandidate {
  name: string;
  path: string;
  preferred: boolean;
}

export interface SshHostEntry {
  alias: string;
  allAliases: string[];
  host: string;
  port: number;
  user: string;
  keyPath: string;
  keyExists: boolean;
  keyCandidates: string[];
  ownKeyCandidates: string[];
  proxyJump?: string;
}

export interface SshConfigInfo {
  home: string;
  sshDir: string;
  configPath: string;
  configExists: boolean;
  keys: SshKeyCandidate[];
}

export interface ConfigChange {
  path: string;
  added: SshHostEntry[];
  changed: Array<{ targetId: string; alias: string; host: string; fromPort: number; toPort: number; keyPath: string; entry: SshHostEntry }>;
  removed: Array<{ targetId: string; alias: string; name: string; host: string }>;
}

// 主进程 wrap() 的统一返回
export interface DevSyncPair { id: string; localDir: string; serverId: string; remoteDir: string; excludes: string[]; enabled: boolean; lastSyncAt: number; lastFiles: string[]; lastError: string; status?: 'changed' | 'queued' | 'uploading' | 'done' | 'error' | 'watching' | 'paused'; lastQueuedAt?: number }
export type CommandStatus = 'running' | 'succeeded' | 'failed' | 'stopped' | 'unknown';
export interface ParallelOutput {
  serverId: string;
  name: string;
  text: string;
  truncated: boolean;
  status: CommandStatus;
  code: number | null;
  signal: string | null;
  error?: string;
}
export interface ParallelSnapshot {
  runId: string;
  revision: number;
  command: string;
  rows: ParallelOutput[];
  status: Exclude<CommandStatus, 'unknown'>;
  historyError: boolean;
  historySkipped: boolean;
}
export type ParallelData = ParallelOutput & { runId: string; revision: number; retained: number; done: boolean };
export type ParallelDone = Omit<ParallelSnapshot, 'rows' | 'command'>;
export interface CommandHistoryEntry { status?: ParallelSnapshot['status']; truncated?: boolean; id: string; at: number; command: string; servers: string[]; source: string; ok: boolean }
export interface StatusPageInfo { enabled: boolean; running: boolean; token: string; port: number; url: string; urls: string[] }
export interface UpdateStatus { available: boolean; version?: string; downloading?: boolean; percent?: number; downloaded?: boolean; error?: string; checked?: boolean }
export interface IpcResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: 'TEXT_CHANGED' | 'TEXT_ENCODING';
}

export type LogSnapshot = { size: number; mtime: number; prefix: string };
export type LogChunk = { raw: Uint8Array; start: number; offset: number; end: number; snapshot: LogSnapshot; currentSize: number };

// 已信任的主机指纹（TOFU 信任库条目）
export interface TrustedHost {
  keyId: string; // 'host|port'
  host: string;
  port: number;
  type: string; // 密钥算法，如 ssh-ed25519
  fp: string; // SHA256:... 指纹
  firstSeen: number;
}

// 本地端口转发规则
export interface ForwardingRule {
  id: string;
  serverId: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  enabled: boolean;
  status?: 'starting' | 'listening' | 'error' | 'stopped';
  error?: string;
}

// 终端会话信息（多开会话列表条目）
export interface TerminalSessionInfo {
  termId: string;
  serverId: string;
  createdAt: number;
}

// ===== 目录同步（预览 → 确认应用） =====
export interface SyncChange {
  action: 'copy' | 'update' | 'delete';
  path: string;
  size: number;
}

export interface SyncPlan {
  id: string;
  serverId: string;
  direction: 'upload' | 'download';
  localDir: string;
  remoteDir: string;
  changes: SyncChange[];
  unchanged: number;
  skipped: string[];
  deleteExtraneous: boolean;
  createdAt: number;
}

export type SyncRunStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled';

export interface SyncRun {
  id: string;
  planId: string;
  status: SyncRunStatus;
  taskIds: string[];
  deleted: number;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}
