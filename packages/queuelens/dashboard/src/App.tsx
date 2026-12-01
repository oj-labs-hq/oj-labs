import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  api,
  type AlertState,
  type AppStatus,
  type JobDetail,
  type JobState,
  type JobSummary,
  type MetricPoint,
  type Session,
  type WorkerInfo,
} from "./api";

type View =
  | { kind: "overview" }
  | { kind: "queue"; app: string; queue: string }
  | { kind: "workers"; app: string }
  | { kind: "settings" };

const fmtMs = (n?: number) =>
  n === undefined
    ? "—"
    : n < 1000
      ? `${Math.round(n)}ms`
      : n < 60_000
        ? `${(n / 1000).toFixed(1)}s`
        : `${Math.round(n / 60_000)}m`;
const fmtNum = (n: number) => n.toLocaleString();
const ago = (ts?: number) => {
  if (!ts) return "—";
  const s = Math.round((Date.now() - ts) / 1000);
  return s < 60
    ? `${s}s ago`
    : s < 3600
      ? `${Math.floor(s / 60)}m ago`
      : s < 86400
        ? `${Math.floor(s / 3600)}h ago`
        : new Date(ts).toLocaleDateString();
};

/** Aggregates metric points per minute across queues. */
function perMinute(points: MetricPoint[], minutes = 60) {
  const end = Math.floor(Date.now() / 60_000) * 60_000;
  const rows = Array.from({ length: minutes }, (_, i) => ({
    ts: end - (minutes - 1 - i) * 60_000,
    completed: 0,
    failed: 0,
    p95: 0,
  }));
  const index = new Map(rows.map((r, i) => [r.ts, i]));
  for (const p of points) {
    const i = index.get(p.ts);
    if (i === undefined) continue;
    rows[i]!.completed += p.completed;
    rows[i]!.failed += p.failed;
    rows[i]!.p95 = Math.max(rows[i]!.p95, p.p95 ?? 0);
  }
  return rows;
}

function LineChart({
  series,
  height = 180,
  format = fmtNum,
}: {
  series: Array<{ label: string; color: string; values: number[] }>;
  height?: number;
  format?: (n: number) => string;
}) {
  const w = 600;
  const pad = { l: 40, r: 8, t: 10, b: 20 };
  const n = series[0]?.values.length ?? 0;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const x = (i: number) => pad.l + (i / Math.max(1, n - 1)) * (w - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / max) * (height - pad.t - pad.b);
  const ticks = [0, max / 2, max];
  return (
    <>
      <div className="legend">
        {series.map((s) => (
          <span key={s.label}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <svg
        className="chart"
        viewBox={`0 0 ${w} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={series.map((s) => s.label).join(", ")}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} />
            <text className="axis" x={pad.l - 6} y={y(t) + 3} textAnchor="end">
              {format(Math.round(t))}
            </text>
          </g>
        ))}
        <text className="axis" x={pad.l} y={height - 4}>
          -60m
        </text>
        <text className="axis" x={w - pad.r} y={height - 4} textAnchor="end">
          now
        </text>
        {series.map((s) => {
          const d = s.values
            .map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
            .join(" ");
          return (
            <g key={s.label}>
              <path
                d={`${d} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`}
                fill={s.color}
                opacity={0.08}
              />
              <path
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
            </g>
          );
        })}
      </svg>
    </>
  );
}

function Overview({
  apps,
  metrics,
  alerts,
  open,
}: {
  apps: AppStatus[];
  metrics: MetricPoint[];
  alerts: AlertState[];
  open: (v: View) => void;
}) {
  const queues = apps.flatMap((a) => a.queues.map((q) => ({ app: a.name, ...q })));
  const sum = (k: JobState) => queues.reduce((s, q) => s + (q.counts[k] ?? 0), 0);
  const rows = perMinute(metrics);
  const done = rows.reduce((s, r) => s + r.completed, 0);
  const failed = rows.reduce((s, r) => s + r.failed, 0);
  const rate = done + failed ? (failed / (done + failed)) * 100 : 0;
  const workers = queues.reduce((s, q) => s + q.workers, 0);
  const firing = alerts.filter((a) => a.firing);
  return (
    <div className="content">
      {apps
        .filter((a) => !a.connected)
        .map((a) => (
          <div key={a.name} className="notice err">
            {a.name}: queue backend unreachable — {a.error ?? "unknown error"}. Showing last known
            state; actions are disabled until it reconnects.
          </div>
        ))}
      {firing.map((a) => (
        <div key={a.rule + a.queue} className="notice err">
          Alert · {a.message}
        </div>
      ))}
      <div className="tiles">
        <div className="tile">
          <div className="label">Waiting</div>
          <div className="value">{fmtNum(sum("waiting"))}</div>
          <div className="sub">{fmtNum(sum("delayed"))} delayed</div>
        </div>
        <div className="tile">
          <div className="label">Active</div>
          <div className="value">{fmtNum(sum("active"))}</div>
          <div className="sub">
            {workers} worker{workers === 1 ? "" : "s"}
          </div>
        </div>
        <div className="tile">
          <div className="label">Processed (60m)</div>
          <div className="value">{fmtNum(done + failed)}</div>
          <div className="sub">{(done / 60).toFixed(1)} / min</div>
        </div>
        <div className="tile">
          <div className="label">Failure rate (60m)</div>
          <div className={`value ${rate > 5 ? "err-text" : ""}`}>{rate.toFixed(1)}%</div>
          <div className="sub">{fmtNum(failed)} failed</div>
        </div>
        <div className="tile">
          <div className="label">Failed (retained)</div>
          <div className={`value ${sum("failed") ? "err-text" : ""}`}>{fmtNum(sum("failed"))}</div>
          <div className="sub">across {queues.length} queues</div>
        </div>
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Throughput</h2>
            <span className="muted" style={{ fontSize: 12 }}>
              jobs per minute
            </span>
          </div>
          <div className="card-body">
            <LineChart
              series={[
                {
                  label: "completed",
                  color: "var(--accent)",
                  values: rows.map((r) => r.completed),
                },
                { label: "failed", color: "var(--err)", values: rows.map((r) => r.failed) },
              ]}
            />
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h2>Processing time</h2>
            <span className="muted" style={{ fontSize: 12 }}>
              p95 per minute
            </span>
          </div>
          <div className="card-body">
            <LineChart
              series={[{ label: "p95", color: "var(--info)", values: rows.map((r) => r.p95) }]}
              format={(n) => fmtMs(n)}
            />
          </div>
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Queues</h2>
        </div>
        <table>
          <thead>
            <tr>
              <th>Queue</th>
              <th className="hide-sm">App</th>
              <th className="num">Waiting</th>
              <th className="num">Active</th>
              <th className="num hide-sm">Delayed</th>
              <th className="num">Failed</th>
              <th className="num hide-sm">Completed</th>
              <th className="num">Workers</th>
            </tr>
          </thead>
          <tbody>
            {queues.map((q) => (
              <tr
                key={q.app + q.name}
                className="click"
                onClick={() => open({ kind: "queue", app: q.app, queue: q.name })}
              >
                <td>
                  <strong>{q.name}</strong>{" "}
                  {q.paused && <span className="badge paused">paused</span>}
                </td>
                <td className="hide-sm muted">{q.app}</td>
                <td className="num">{fmtNum(q.counts.waiting + (q.counts.paused ?? 0))}</td>
                <td className="num">{fmtNum(q.counts.active)}</td>
                <td className="num hide-sm">{fmtNum(q.counts.delayed)}</td>
                <td className={`num ${q.counts.failed ? "err-text" : ""}`}>
                  {fmtNum(q.counts.failed)}
                </td>
                <td className="num hide-sm">{fmtNum(q.counts.completed)}</td>
                <td className={`num ${q.workers === 0 && q.counts.waiting > 0 ? "warn-text" : ""}`}>
                  {q.workers}
                </td>
              </tr>
            ))}
            {!queues.length && (
              <tr>
                <td colSpan={8} className="empty">
                  No queues discovered yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function JobDrawer({
  app,
  queue,
  id,
  admin,
  onClose,
  onChanged,
}: {
  app: string;
  queue: string;
  id: string;
  admin: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [job, setJob] = useState<JobDetail>();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () => api.job(app, queue, id).then(setJob, (e: Error) => setError(e.message)),
    [app, queue, id],
  );
  useEffect(() => void load(), [load]);
  const act = async (action: "retry" | "remove" | "promote") => {
    if (action === "remove" && !confirm(`Remove job ${id}? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const r = await api.jobAction(app, queue, id, action);
      setResult(r);
      onChanged();
      if (action !== "remove") await load();
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer" aria-label={`Job ${id}`}>
        <div className="drawer-head">
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <h2>
              {job?.name ?? "Job"} <span className="muted mono">#{id}</span>
            </h2>
            <div style={{ flex: 1 }} />
            <button className="btn" onClick={onClose} aria-label="Close">
              Close
            </button>
          </div>
          {job && (
            <div>
              <span className={`badge ${job.state}`}>{job.state}</span>{" "}
              <span className="muted" style={{ fontSize: 12.5 }}>
                {queue} · {app}
              </span>
            </div>
          )}
          {job && admin && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                className="btn primary"
                disabled={busy || job.state !== "failed"}
                onClick={() => act("retry")}
              >
                Retry
              </button>
              <button
                className="btn"
                disabled={busy || job.state !== "delayed"}
                onClick={() => act("promote")}
              >
                Run now
              </button>
              <button
                className="btn danger"
                disabled={busy || job.state === "active"}
                onClick={() => act("remove")}
                title={
                  job.state === "active"
                    ? "Active jobs cannot be removed while a worker holds them"
                    : ""
                }
              >
                Remove
              </button>
            </div>
          )}
          {!admin && (
            <div className="muted" style={{ fontSize: 12.5 }}>
              Read-only session: actions require the admin token.
            </div>
          )}
          {result && <div className={`notice ${result.ok ? "ok" : "err"}`}>{result.message}</div>}
        </div>
        {error && (
          <section>
            <div className="notice err">{error}</div>
          </section>
        )}
        {job && (
          <>
            <section>
              <div className="kv">
                <div className="k">Job ID</div>
                <div className="mono">{job.id}</div>
                <div className="k">Queue</div>
                <div>{job.queue}</div>
                <div className="k">Created</div>
                <div>{new Date(job.createdAt).toLocaleString()}</div>
                <div className="k">Started</div>
                <div>{job.processedAt ? new Date(job.processedAt).toLocaleString() : "—"}</div>
                <div className="k">Finished</div>
                <div>{job.finishedAt ? new Date(job.finishedAt).toLocaleString() : "—"}</div>
                <div className="k">Processing time</div>
                <div>{fmtMs(job.durationMs)}</div>
                <div className="k">Attempts</div>
                <div>
                  {job.attemptsMade}
                  {job.maxAttempts ? ` of ${job.maxAttempts}` : ""}
                </div>
                {job.delay ? (
                  <>
                    <div className="k">Runs in</div>
                    <div>{fmtMs(job.delay)}</div>
                  </>
                ) : null}
              </div>
            </section>
            {job.failedReason && (
              <section>
                <h3>Error</h3>
                <div className="notice err">{job.failedReason}</div>
                {job.stacktrace.length > 0 && (
                  <pre className="code">{job.stacktrace[job.stacktrace.length - 1]}</pre>
                )}
              </section>
            )}
            <section>
              <h3>
                Payload{" "}
                <span className="badge">
                  {job.dataVisibility === "keys" ? "structure only" : job.dataVisibility}
                </span>
              </h3>
              <pre className="code">{JSON.stringify(job.data, null, 2)}</pre>
              {job.dataVisibility === "keys" && (
                <div className="muted" style={{ fontSize: 12 }}>
                  Values are hidden by default. Set <code>payloads</code> to <code>redacted</code>{" "}
                  or <code>full</code> in queuelens.config.json to show more.
                </div>
              )}
            </section>
            {job.returnValue !== undefined && (
              <section>
                <h3>Return value</h3>
                <pre className="code">{JSON.stringify(job.returnValue, null, 2)}</pre>
              </section>
            )}
            <section>
              <h3>Execution history</h3>
              {job.history.length ? (
                <ul className="timeline">
                  {job.history.map((h, i) => (
                    <li key={i}>
                      <span className="muted mono">{new Date(h.at).toLocaleTimeString()}</span>
                      <span>
                        <span className={`badge ${h.type}`}>{h.type}</span>{" "}
                        {h.failedReason && <span className="err-text">{h.failedReason}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="muted" style={{ fontSize: 13 }}>
                  No events observed since QueueLens started.
                </div>
              )}
            </section>
            {job.logs.length > 0 && (
              <section>
                <h3>Logs</h3>
                <pre className="code">{job.logs.join("\n")}</pre>
              </section>
            )}
          </>
        )}
      </aside>
    </>
  );
}

function QueueView({
  app,
  queue,
  status,
  admin,
  tick,
}: {
  app: string;
  queue: string;
  status?: AppStatus;
  admin: boolean;
  tick: number;
}) {
  const info = status?.queues.find((q) => q.name === queue);
  const [state, setState] = useState<JobState>(
    info && info.counts.failed > 0 ? "failed" : "waiting",
  );
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string>();
  const [metrics, setMetrics] = useState<MetricPoint[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; message: string }>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    api.jobs(app, queue, state, search).then(
      (j) => {
        setJobs(j);
        setError(undefined);
      },
      (e: Error) => setError(e.message),
    );
    api.metrics(app, queue).then(setMetrics, () => undefined);
  }, [app, queue, state, search]);
  useEffect(() => {
    const t = setTimeout(load, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, tick, search]);
  const rows = perMinute(metrics);
  const queueAction = async (action: "pause" | "resume" | "retry-failed") => {
    if (action === "retry-failed" && !confirm(`Retry up to 100 failed jobs in ${queue}?`)) return;
    try {
      setMessage(await api.queueAction(app, queue, action));
      load();
    } catch (e) {
      setMessage({ ok: false, message: (e as Error).message });
    }
  };
  const tabs: JobState[] = [
    "waiting",
    "active",
    "delayed",
    "failed",
    "completed",
    ...(info?.paused ? (["paused"] as JobState[]) : []),
  ];
  return (
    <div className="content">
      {message && <div className={`notice ${message.ok ? "ok" : "err"}`}>{message.message}</div>}
      {error && <div className="notice err">{error}</div>}
      <div className="tiles">
        {(["waiting", "active", "delayed", "failed", "completed"] as JobState[]).map((s) => (
          <div className="tile" key={s}>
            <div className="label" style={{ textTransform: "capitalize" }}>
              {s}
            </div>
            <div className={`value ${s === "failed" && info?.counts.failed ? "err-text" : ""}`}>
              {fmtNum((info?.counts[s] ?? 0) + (s === "waiting" ? (info?.counts.paused ?? 0) : 0))}
            </div>
          </div>
        ))}
        <div className="tile">
          <div className="label">Workers</div>
          <div className="value">{info?.workers ?? 0}</div>
          <div className="sub">{info?.paused ? "queue paused" : "processing"}</div>
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Throughput</h2>
        </div>
        <div className="card-body">
          <LineChart
            height={140}
            series={[
              { label: "completed", color: "var(--accent)", values: rows.map((r) => r.completed) },
              { label: "failed", color: "var(--err)", values: rows.map((r) => r.failed) },
            ]}
          />
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Jobs</h2>
          <div className="spacer" />
          <input
            className="input"
            placeholder="Search name, id or error"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search jobs"
          />
          {admin && (
            <>
              {info?.paused ? (
                <button className="btn" onClick={() => queueAction("resume")}>
                  Resume
                </button>
              ) : (
                <button className="btn" onClick={() => queueAction("pause")}>
                  Pause
                </button>
              )}
              <button
                className="btn"
                disabled={!info?.counts.failed}
                onClick={() => queueAction("retry-failed")}
              >
                Retry failed
              </button>
            </>
          )}
        </div>
        <div className="tabs" role="tablist">
          {tabs.map((s) => (
            <button
              key={s}
              role="tab"
              aria-selected={s === state}
              className={`tab${s === state ? " active" : ""}`}
              onClick={() => setState(s)}
              style={{ textTransform: "capitalize" }}
            >
              {s}
              <span className="n">{fmtNum(info?.counts[s] ?? 0)}</span>
            </button>
          ))}
        </div>
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Name</th>
              <th className="num hide-sm">Attempts</th>
              <th className="num">Duration</th>
              <th className="hide-sm">Created</th>
              <th>{state === "failed" ? "Error" : state === "delayed" ? "Runs in" : "Finished"}</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id} className="click" onClick={() => setOpen(j.id)}>
                <td className="mono">{j.id}</td>
                <td>{j.name}</td>
                <td className="num hide-sm">
                  {j.attemptsMade}
                  {j.maxAttempts ? `/${j.maxAttempts}` : ""}
                </td>
                <td className="num">{fmtMs(j.durationMs)}</td>
                <td className="hide-sm muted">{ago(j.createdAt)}</td>
                <td className={state === "failed" ? "err-text trunc" : "muted"}>
                  {state === "failed"
                    ? j.failedReason
                    : state === "delayed"
                      ? fmtMs(j.delay)
                      : ago(j.finishedAt)}
                </td>
              </tr>
            ))}
            {!jobs.length && (
              <tr>
                <td colSpan={6} className="empty">
                  No {state} jobs{search ? " match your search" : ""}.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {open && (
        <JobDrawer
          app={app}
          queue={queue}
          id={open}
          admin={admin}
          onClose={() => setOpen(undefined)}
          onChanged={load}
        />
      )}
    </div>
  );
}

function Workers({ app, tick }: { app: string; tick: number }) {
  const [workers, setWorkers] = useState<WorkerInfo[]>([]);
  const [error, setError] = useState<string>();
  useEffect(
    () => void api.workers(app).then(setWorkers, (e: Error) => setError(e.message)),
    [app, tick],
  );
  return (
    <div className="content">
      {error && <div className="notice err">{error}</div>}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Worker</th>
              <th>Queue</th>
              <th className="hide-sm">Address</th>
              <th className="num">Connected</th>
              <th className="num">Idle</th>
            </tr>
          </thead>
          <tbody>
            {workers.map((w) => (
              <tr key={w.queue + w.id}>
                <td className="mono">{w.name ?? w.id}</td>
                <td>{w.queue}</td>
                <td className="hide-sm muted mono">{w.address ?? "—"}</td>
                <td className="num">
                  {w.ageSeconds !== undefined ? fmtMs(w.ageSeconds * 1000) : "—"}
                </td>
                <td className="num">
                  {w.idleSeconds !== undefined ? fmtMs(w.idleSeconds * 1000) : "—"}
                </td>
              </tr>
            ))}
            {!workers.length && (
              <tr>
                <td colSpan={5} className="empty">
                  No workers connected. Jobs will wait until a worker starts.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Settings({ session, apps }: { session?: Session; apps: AppStatus[] }) {
  return (
    <div className="content">
      <div className="card">
        <div className="card-head">
          <h2>Session</h2>
        </div>
        <div className="card-body kv">
          <div className="k">Access</div>
          <div>{session?.role === "admin" ? "Admin (can retry, remove, pause)" : "Read-only"}</div>
          <div className="k">Mode</div>
          <div>
            {session?.mode === "demo"
              ? "Demo — in-memory queues with a synthetic workload"
              : "Live"}
          </div>
          <div className="k">Payloads</div>
          <div>
            {session?.payloads === "keys" ? "Structure only (values hidden)" : session?.payloads}
          </div>
          <div className="k">Version</div>
          <div className="mono">{session?.version}</div>
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Connections</h2>
        </div>
        <table>
          <thead>
            <tr>
              <th>App</th>
              <th>Backend</th>
              <th>Status</th>
              <th className="num">Latency</th>
              <th>Last poll</th>
            </tr>
          </thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.name}>
                <td>{a.name}</td>
                <td>{a.kind}</td>
                <td className={a.connected ? "ok-text" : "err-text"}>
                  {a.connected ? "connected" : a.error}
                </td>
                <td className="num">{fmtMs(a.latencyMs)}</td>
                <td className="muted">{ago(a.lastPollAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type IconName = "overview" | "queue" | "workers" | "settings" | "panel";

/** Stroke icons drawn on a 24px grid, sized by CSS. */
function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    overview: (
      <>
        <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
      </>
    ),
    queue: (
      <>
        <path d="M4 6.5h16" />
        <path d="M4 12h11" />
        <path d="M4 17.5h6" />
      </>
    ),
    workers: (
      <>
        <rect x="6" y="6" width="12" height="12" rx="2" />
        <path d="M9.5 2.5v3M14.5 2.5v3M9.5 18.5v3M14.5 18.5v3M2.5 9.5h3M2.5 14.5h3M18.5 9.5h3M18.5 14.5h3" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" />
      </>
    ),
    panel: (
      <>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
        <path d="M9.5 4.5v15" />
      </>
    ),
  };
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

/** Sidebar collapse state, remembered per browser and toggled with the "[" key. */
function useCollapsedSidebar(storageKey: string): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "1";
    } catch {
      return false;
    }
  });
  const toggle = useCallback(() => setCollapsed((c) => !c), []);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, collapsed ? "1" : "0");
    } catch {
      // storage unavailable (private mode): state simply resets on reload
    }
  }, [collapsed, storageKey]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key !== "[" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))
        return;
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);
  return [collapsed, toggle];
}

export function App() {
  const [session, setSession] = useState<Session>();
  const [apps, setApps] = useState<AppStatus[]>([]);
  const [metrics, setMetrics] = useState<MetricPoint[]>([]);
  const [alerts, setAlerts] = useState<AlertState[]>([]);
  const [view, setView] = useState<View>({ kind: "overview" });
  const [live, setLive] = useState(false);
  const [tick, setTick] = useState(0);
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      const o = await api.overview();
      setApps(o.apps);
      setMetrics(o.metrics);
      setAlerts(o.alerts);
      setError(undefined);
      setTick((t) => t + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    api.session().then(setSession, (e: Error) => setError(e.message));
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let ws: WebSocket | undefined;
    let closed = false;
    let retry = 500;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      ws = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`,
      );
      ws.onopen = () => {
        setLive(true);
        retry = 500;
      };
      ws.onclose = () => {
        setLive(false);
        if (!closed) setTimeout(connect, (retry = Math.min(retry * 2, 8000)));
      };
      // Coalesce bursts of job events into at most one refresh per second.
      ws.onmessage = () => {
        if (!pending)
          pending = setTimeout(() => {
            pending = undefined;
            void refresh();
          }, 1000);
      };
    };
    connect();
    const poll = setInterval(refresh, 10_000);
    return () => {
      closed = true;
      ws?.close();
      clearInterval(poll);
    };
  }, [refresh]);

  const [collapsed, toggleSidebar] = useCollapsedSidebar("queuelens.sidebar");
  const admin = session?.role === "admin";
  const title =
    view.kind === "overview"
      ? "Overview"
      : view.kind === "queue"
        ? view.queue
        : view.kind === "workers"
          ? "Workers"
          : "Settings";
  const appStatus = view.kind === "queue" ? apps.find((a) => a.name === view.app) : undefined;
  const failedTotal = useMemo(
    () => apps.flatMap((a) => a.queues).reduce((s, q) => s + q.counts.failed, 0),
    [apps],
  );

  const navItem = (
    key: string,
    label: string,
    icon: IconName,
    active: boolean,
    onClick: () => void,
    count?: { value: number; error?: boolean },
  ) => (
    <button
      key={key}
      className={`nav${active ? " active" : ""}`}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      title={collapsed ? `${label}${count ? ` (${fmtNum(count.value)})` : ""}` : undefined}
    >
      <Icon name={icon} />
      {/* Queues share one icon, so the collapsed rail shows a monogram to tell them apart. */}
      {icon === "queue" && (
        <span className="monogram" aria-hidden="true">
          {label.slice(0, 2)}
        </span>
      )}
      <span className="nav-label">{label}</span>
      {count && count.value > 0 && (
        <span className={`count${count.error ? " err" : ""}`}>{fmtNum(count.value)}</span>
      )}
    </button>
  );

  return (
    <div className={`app${collapsed ? " collapsed" : ""}`}>
      <nav className="side" aria-label="Navigation">
        <div className="brand">
          <div className="logo" aria-hidden>
            <svg width="14" height="14" viewBox="0 0 32 32">
              <rect x="5" y="7" width="22" height="4" rx="2" fill="#fff" />
              <rect x="5" y="14" width="15" height="4" rx="2" fill="#fff" opacity=".8" />
              <rect x="5" y="21" width="8" height="4" rx="2" fill="#fff" opacity=".6" />
            </svg>
          </div>
          <span className="nav-label">
            QueueLens <small>OJ Labs</small>
          </span>
        </div>
        {navItem(
          "overview",
          "Overview",
          "overview",
          view.kind === "overview",
          () => setView({ kind: "overview" }),
          { value: failedTotal, error: true },
        )}
        {apps.map((a) => (
          <div key={a.name} className="nav-group">
            <h3 title={collapsed ? a.name : undefined}>
              <span className="nav-label">
                {a.name} {!a.connected && <span className="err-text">· offline</span>}
              </span>
            </h3>
            {a.queues.map((q) =>
              navItem(
                q.name,
                q.name,
                "queue",
                view.kind === "queue" && view.queue === q.name && view.app === a.name,
                () => setView({ kind: "queue", app: a.name, queue: q.name }),
                q.counts.failed
                  ? { value: q.counts.failed, error: true }
                  : { value: q.counts.waiting + q.counts.active },
              ),
            )}
            {navItem(
              `${a.name}-workers`,
              "Workers",
              "workers",
              view.kind === "workers" && view.app === a.name,
              () => setView({ kind: "workers", app: a.name }),
              { value: a.queues.reduce((s, q) => s + q.workers, 0) },
            )}
          </div>
        ))}
        <div className="nav-group">
          <h3>
            <span className="nav-label">System</span>
          </h3>
          {navItem("settings", "Settings", "settings", view.kind === "settings", () =>
            setView({ kind: "settings" }),
          )}
        </div>
        <div className="side-footer">
          <span className="nav-label muted">v{session?.version ?? ""}</span>
        </div>
      </nav>
      <main className="main">
        <header className="header">
          <button
            className="icon-btn hide-sm"
            onClick={toggleSidebar}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            title={`${collapsed ? "Expand" : "Collapse"} sidebar ( [ )`}
          >
            <Icon name="panel" />
          </button>
          <h1>{title}</h1>
          {view.kind === "queue" && <span className="muted hide-sm">{view.app}</span>}
          <div className="spacer" />
          {session?.mode === "demo" && <span className="pill demo">Demo data</span>}
          {!admin && session && <span className="pill">Read-only</span>}
          <span className="pill">
            <span className={`dot ${live ? "ok" : "bad"}`} />
            {live ? "Live" : "Reconnecting"}
          </span>
        </header>
        {error && (
          <div className="content" style={{ paddingBottom: 0 }}>
            <div className="notice err">{error}</div>
          </div>
        )}
        {view.kind === "overview" && (
          <Overview apps={apps} metrics={metrics} alerts={alerts} open={setView} />
        )}
        {view.kind === "queue" && (
          <QueueView
            key={view.app + view.queue}
            app={view.app}
            queue={view.queue}
            status={appStatus}
            admin={admin}
            tick={tick}
          />
        )}
        {view.kind === "workers" && <Workers app={view.app} tick={tick} />}
        {view.kind === "settings" && <Settings session={session} apps={apps} />}
      </main>
    </div>
  );
}
