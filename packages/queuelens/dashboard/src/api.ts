export const STATES = [
  "waiting",
  "active",
  "delayed",
  "failed",
  "completed",
  "paused",
  "prioritized",
  "waiting-children",
] as const;
export type JobState = (typeof STATES)[number];
export type Counts = Record<JobState, number>;

export interface QueueInfo {
  name: string;
  counts: Counts;
  paused: boolean;
  workers: number;
}
export interface AppStatus {
  name: string;
  kind: string;
  connected: boolean;
  latencyMs?: number;
  error?: string;
  lastPollAt?: number;
  queues: QueueInfo[];
}
export interface MetricPoint {
  ts: number;
  app: string;
  queue: string;
  completed: number;
  failed: number;
  waiting: number;
  active: number;
  delayed: number;
  p50?: number;
  p95?: number;
  avg?: number;
}
export interface AlertState {
  rule: string;
  app: string;
  queue?: string;
  firing: boolean;
  value: number;
  since?: number;
  message: string;
}
export interface JobSummary {
  id: string;
  queue: string;
  name: string;
  state: string;
  attemptsMade: number;
  maxAttempts?: number;
  createdAt: number;
  processedAt?: number;
  finishedAt?: number;
  delay?: number;
  failedReason?: string;
  progress?: unknown;
  durationMs?: number;
}
export interface JobDetail extends JobSummary {
  data: unknown;
  dataVisibility: "keys" | "redacted" | "full";
  returnValue?: unknown;
  stacktrace: string[];
  opts: Record<string, unknown>;
  logs: string[];
  history: Array<{ type: string; at: number; failedReason?: string }>;
}
export interface WorkerInfo {
  id: string;
  name?: string;
  queue: string;
  address?: string;
  ageSeconds?: number;
  idleSeconds?: number;
}
export interface ActionResult {
  ok: boolean;
  state?: string;
  message: string;
  retried?: number;
}
export interface Session {
  role: "viewer" | "admin";
  version: string;
  mode: "demo" | "live";
  payloads: string;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { "x-queuelens": "1", ...(init.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409)
    throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

const seg = (s: string) => encodeURIComponent(s);
export const api = {
  session: () => call<Session>("/api/session"),
  overview: () =>
    call<{ apps: AppStatus[]; alerts: AlertState[]; metrics: MetricPoint[] }>("/api/overview"),
  metrics: (app: string, queue: string, range = 60) =>
    call<MetricPoint[]>(`/api/metrics?app=${seg(app)}&queue=${seg(queue)}&range=${range}`),
  jobs: (app: string, queue: string, state: JobState, search = "", start = 0) =>
    call<JobSummary[]>(
      `/api/queues/${seg(app)}/${seg(queue)}/jobs?state=${state}&start=${start}&limit=50${search ? `&search=${seg(search)}` : ""}`,
    ),
  job: (app: string, queue: string, id: string) =>
    call<JobDetail>(`/api/jobs/${seg(app)}/${seg(queue)}/${seg(id)}`),
  jobAction: (app: string, queue: string, id: string, action: "retry" | "remove" | "promote") =>
    call<ActionResult>(`/api/jobs/${seg(app)}/${seg(queue)}/${seg(id)}/${action}`, {
      method: "POST",
    }),
  queueAction: (app: string, queue: string, action: "pause" | "resume" | "retry-failed") =>
    call<ActionResult>(`/api/queues/${seg(app)}/${seg(queue)}/${action}`, { method: "POST" }),
  workers: (app: string) => call<WorkerInfo[]>(`/api/workers/${seg(app)}`),
};
