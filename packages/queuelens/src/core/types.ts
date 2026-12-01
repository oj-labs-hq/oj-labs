export const JOB_STATES = [
  "waiting",
  "active",
  "completed",
  "failed",
  "delayed",
  "paused",
  "prioritized",
  "waiting-children",
] as const;
export type JobState = (typeof JOB_STATES)[number];

export type QueueCounts = Record<JobState, number>;

export interface JobSummary {
  id: string;
  queue: string;
  name: string;
  state: JobState | "unknown";
  attemptsMade: number;
  maxAttempts?: number;
  /** When the job was created (ms since epoch). */
  createdAt: number;
  processedAt?: number;
  finishedAt?: number;
  /** Delay in ms for delayed jobs. */
  delay?: number;
  failedReason?: string;
  progress?: number | object | string | boolean;
  /** finishedAt − processedAt, when both are known. */
  durationMs?: number;
}

export interface JobDetail extends JobSummary {
  /** Payload after applying the payload visibility policy. */
  data: unknown;
  dataVisibility: PayloadVisibility;
  returnValue?: unknown;
  stacktrace: string[];
  opts: Record<string, unknown>;
  logs: string[];
}

export interface QueueInfo {
  name: string;
  counts: QueueCounts;
  paused: boolean;
  workers: number;
}

export interface WorkerInfo {
  id: string;
  name?: string;
  queue: string;
  address?: string;
  /** Seconds since the worker connected. */
  ageSeconds?: number;
  /** Seconds since the worker last ran a command. */
  idleSeconds?: number;
}

export interface AdapterCapabilities {
  retry: boolean;
  remove: boolean;
  promote: boolean;
  pause: boolean;
  /** Whether active jobs can be cancelled. BullMQ cannot stop a running job from outside the worker. */
  cancelActive: boolean;
  logs: boolean;
  workers: boolean;
}

export type QueueEventType =
  | "waiting"
  | "active"
  | "completed"
  | "failed"
  | "delayed"
  | "progress"
  | "stalled"
  | "removed"
  | "paused"
  | "resumed";

export interface QueueEvent {
  type: QueueEventType;
  queue: string;
  jobId?: string;
  at: number;
  failedReason?: string;
}

export interface HealthStatus {
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

export interface ActionResult {
  ok: boolean;
  /** State re-read from the backend after the action. Success is only reported when confirmed. */
  state?: JobState | "unknown" | "missing";
  message: string;
}

/**
 * Contract every queue backend implements. Methods must reflect what the backend actually
 * supports (see `capabilities`); unsupported operations throw `QL_UNSUPPORTED`.
 */
export interface QueueAdapter {
  readonly kind: string;
  readonly capabilities: AdapterCapabilities;
  listQueues(): Promise<string[]>;
  getQueue(queue: string): Promise<QueueInfo>;
  listJobs(queue: string, state: JobState, start: number, end: number): Promise<JobSummary[]>;
  getJob(queue: string, id: string): Promise<JobDetail | undefined>;
  retryJob(queue: string, id: string): Promise<ActionResult>;
  removeJob(queue: string, id: string): Promise<ActionResult>;
  promoteJob(queue: string, id: string): Promise<ActionResult>;
  pauseQueue(queue: string): Promise<ActionResult>;
  resumeQueue(queue: string): Promise<ActionResult>;
  listWorkers(queue: string): Promise<WorkerInfo[]>;
  health(): Promise<HealthStatus>;
  subscribe(queues: string[], listener: (e: QueueEvent) => void): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

export type PayloadVisibility = "keys" | "redacted" | "full";
