import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  api,
  decodeBody,
  type CapturedRequest,
  type Comparison,
  type Info,
  type RequestSummary,
} from "./api";

const statusClass = (s?: number) => (s ? `status s${Math.floor(s / 100)}` : "status");
const timeAgo = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
};
const ms = (n?: number) =>
  n === undefined ? "" : n < 1000 ? `${Math.round(n)}ms` : `${(n / 1000).toFixed(2)}s`;
const bytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;

/** Minimal JSON syntax highlighting without dangerouslySetInnerHTML. */
function JsonView({ text }: { text: string }) {
  let pretty = text;
  let parsed = false;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
    parsed = true;
  } catch {
    // not JSON
  }
  if (!parsed)
    return (
      <pre className="code">
        {text || <span style={{ color: "var(--faint)" }}>(empty body)</span>}
      </pre>
    );
  const parts: ReactNode[] = [];
  const re =
    /("(?:\\.|[^"\\])*")(\s*:)?|\b(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b(true|false|null)\b/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(pretty))) {
    parts.push(pretty.slice(last, m.index));
    if (m[1])
      parts.push(
        <span key={i++} className={m[2] ? "json-key" : "json-str"}>
          {m[1]}
        </span>,
        m[2] ?? "",
      );
    else if (m[3])
      parts.push(
        <span key={i++} className="json-num">
          {m[3]}
        </span>,
      );
    else
      parts.push(
        <span key={i++} className="json-lit">
          {m[4]}
        </span>,
      );
    last = re.lastIndex;
  }
  parts.push(pretty.slice(last));
  return <pre className="code">{parts}</pre>;
}

function Headers({ headers }: { headers: Array<[string, string]> }) {
  if (!headers.length) return <div className="notice">No headers.</div>;
  return (
    <div className="kv">
      {headers.flatMap(([k, v], i) => [
        <div className="k" key={`k${i}`}>
          {k}
        </div>,
        <div className="mono" key={`v${i}`}>
          {v}
        </div>,
      ])}
    </div>
  );
}

type Tab = "body" | "headers" | "response" | "details";

function Detail({
  req,
  info,
  onReplayed,
  onDelete,
  compareWith,
  onCompare,
}: {
  req: CapturedRequest;
  info?: Info;
  onReplayed: (r: CapturedRequest) => void;
  onDelete: () => void;
  compareWith?: string;
  onCompare: () => void;
}) {
  const [tab, setTab] = useState<Tab>("body");
  const endpoint = info?.endpoints.find((e) => e.name === req.endpoint);
  const [target, setTarget] = useState(endpoint?.forward ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const body = useMemo(() => decodeBody(req), [req]);
  // After a replay the view switches to the new replay record; keep the result message and
  // target visible across that switch instead of resetting them.
  const keepState = useRef(false);

  useEffect(() => {
    if (keepState.current) {
      keepState.current = false;
      return;
    }
    setTarget(endpoint?.forward ?? "");
    setMessage(undefined);
  }, [req.id, endpoint?.forward]);

  const replay = async (resign = false) => {
    setBusy(true);
    setMessage(undefined);
    try {
      const r = await api.replay(req.id, target || undefined, resign);
      setMessage({
        text: `Replayed → ${r.replayTarget} responded ${r.response?.status ?? "—"}${r.response?.error ? ` (${r.response.error})` : ""}`,
        error: !r.response || r.response.status >= 400,
      });
      keepState.current = true;
      onReplayed(r);
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };
  const copy = async (format: "curl" | "http") => {
    const text = await api.exportText(req.id, format);
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setMessage({ text: `Copied as ${format === "curl" ? "curl command" : ".http request"}.` });
  };

  return (
    <div>
      <div className="detail-head">
        <h2>
          {req.method} {req.url}
          {req.kind === "replay" && <span className="tag replay">replay</span>}
        </h2>
        <div className="detail-sub">
          <span className={statusClass(req.response?.status)}>{req.response?.status ?? "—"}</span>
          <span>{new Date(req.receivedAt).toLocaleString()}</span>
          <span>{ms(req.response?.durationMs)}</span>
          <span>{bytes(req.bodySize)}</span>
          <span className="mono">{req.id}</span>
          {req.replayOf && (
            <span>
              replay of <span className="mono">{req.replayOf}</span>
            </span>
          )}
        </div>
        <div className="actions">
          <input
            className="input"
            style={{ flex: "1 1 260px", minWidth: 0 }}
            placeholder="Replay target, e.g. http://localhost:3000/api/webhooks"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            aria-label="Replay target URL"
          />
          <button className="btn primary" disabled={busy || !target} onClick={() => replay(false)}>
            ↻ Replay
          </button>
          {endpoint?.signature && (
            <button
              className="btn"
              disabled={busy || !target}
              onClick={() => replay(true)}
              title="Re-sign with a fresh timestamp"
            >
              Replay re-signed
            </button>
          )}
          <button className="btn" onClick={() => copy("curl")}>
            Copy curl
          </button>
          <a
            className="btn"
            style={{ display: "inline-flex", alignItems: "center", textDecoration: "none" }}
            href={`/api/requests/${req.id}/export?format=json`}
          >
            Export fixture
          </a>
          <button className="btn" onClick={onCompare}>
            {compareWith
              ? compareWith === req.id
                ? "Comparing…"
                : "Compare with selected"
              : "Compare"}
          </button>
          <button className="btn" onClick={onDelete} aria-label="Delete request">
            Delete
          </button>
        </div>
        {message && (
          <div className={`notice${message.error ? " err" : ""}`} style={{ marginBottom: 14 }}>
            {message.text}
          </div>
        )}
      </div>
      <div className="tabs" role="tablist">
        {(["body", "headers", "response", "details"] as Tab[]).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={`tab${tab === t ? " active" : ""}`}
            onClick={() => setTab(t)}
          >
            {t === "body"
              ? "Payload"
              : t === "headers"
                ? `Headers (${req.headers.length})`
                : t === "response"
                  ? "Response"
                  : "Details"}
          </button>
        ))}
      </div>
      <div className="section">
        {tab === "body" && (
          <>
            {req.bodyTruncated && (
              <div className="notice err" style={{ marginBottom: 10 }}>
                Body exceeded the capture limit and was truncated.
              </div>
            )}
            {body.binary ? (
              <>
                <div className="notice" style={{ marginBottom: 10 }}>
                  Binary payload shown as base64.
                </div>
                <pre className="code">{body.text}</pre>
              </>
            ) : (
              <JsonView text={body.text} />
            )}
          </>
        )}
        {tab === "headers" && <Headers headers={req.headers} />}
        {tab === "response" &&
          (req.response ? (
            <div style={{ display: "grid", gap: 12 }}>
              <div className="detail-sub" style={{ marginTop: 0 }}>
                <span className={statusClass(req.response.status)}>{req.response.status}</span>
                <span>source: {req.response.source}</span>
                <span>{ms(req.response.durationMs)}</span>
                {req.replayTarget && (
                  <span>
                    target: <span className="mono">{req.replayTarget}</span>
                  </span>
                )}
              </div>
              {req.response.error && <div className="notice err">{req.response.error}</div>}
              <Headers headers={req.response.headers} />
              {req.response.bodyPreview !== undefined && (
                <JsonView text={req.response.bodyPreview} />
              )}
            </div>
          ) : (
            <div className="notice">No response recorded.</div>
          ))}
        {tab === "details" && (
          <div className="kv">
            <div className="k">endpoint</div>
            <div>
              {req.endpoint}
              {endpoint ? ` (${endpoint.path})` : ""}
            </div>
            <div className="k">content-type</div>
            <div className="mono">{req.contentType ?? "—"}</div>
            <div className="k">remote address</div>
            <div className="mono">{req.remoteAddress ?? "—"}</div>
            <div className="k">signature</div>
            <div>
              {req.signature ? (
                <>
                  {req.signature.provider}:{" "}
                  <span className={`tag ${req.signature.valid ? "good" : "bad"}`}>
                    {req.signature.valid ? "valid" : `invalid: ${req.signature.reason}`}
                  </span>
                </>
              ) : (
                "not verified"
              )}
            </div>
            <div className="k">kind</div>
            <div>{req.kind}</div>
          </div>
        )}
      </div>
    </div>
  );
}

function CompareView({ a, b, onClose }: { a: string; b: string; onClose: () => void }) {
  const [data, setData] = useState<Comparison>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api.compare(a, b).then(setData, (e: Error) => setError(e.message));
  }, [a, b]);
  const fmt = (v: unknown) => (v === undefined ? "∅" : JSON.stringify(v));
  return (
    <div>
      <div className="detail-head">
        <h2>Compare requests</h2>
        <div className="detail-sub">
          <span className="mono">{a}</span>
          <span>→</span>
          <span className="mono">{b}</span>
        </div>
        <div className="actions">
          <button className="btn" onClick={onClose}>
            Close comparison
          </button>
        </div>
      </div>
      <div className="section">
        {error && <div className="notice err">{error}</div>}
        {data && (
          <>
            {data.method && (
              <div className="diff-row">
                <span>method</span>
                <span className="diff-a">{data.method.a}</span>
                <span className="diff-b">{data.method.b}</span>
              </div>
            )}
            {data.path && (
              <div className="diff-row">
                <span>path</span>
                <span className="diff-a">{data.path.a}</span>
                <span className="diff-b">{data.path.b}</span>
              </div>
            )}
            {data.headers.map((h) => (
              <div className="diff-row" key={h.name}>
                <span>{h.name}</span>
                <span className="diff-a">{h.a ?? "∅"}</span>
                <span className="diff-b">{h.b ?? "∅"}</span>
              </div>
            ))}
            {data.body.type === "json"
              ? data.body.changes.map((c) => (
                  <div className="diff-row" key={c.path}>
                    <span>{c.path}</span>
                    <span className="diff-a">{fmt(c.before)}</span>
                    <span className="diff-b">{fmt(c.after)}</span>
                  </div>
                ))
              : !data.body.equal && (
                  <div className="diff-row">
                    <span>body</span>
                    <span className="diff-a">text differs</span>
                    <span />
                  </div>
                )}
            {!data.method &&
              !data.path &&
              !data.headers.length &&
              (data.body.type === "json" ? !data.body.changes.length : data.body.equal) && (
                <div className="notice">
                  The requests are equivalent (ignoring date, request ids and user-agent).
                </div>
              )}
          </>
        )}
      </div>
    </div>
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
  const [collapsed, toggleSidebar] = useCollapsedSidebar("webhooklab.sidebar");
  const [info, setInfo] = useState<Info>();
  const [items, setItems] = useState<RequestSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const [selected, setSelected] = useState<CapturedRequest>();
  const [endpoint, setEndpoint] = useState("");
  const [method, setMethod] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string>();
  const [compare, setCompare] = useState<{ a: string; b?: string }>();
  const filtersRef = useRef({ endpoint, method, status, search });
  filtersRef.current = { endpoint, method, status, search };

  const params = useCallback(() => {
    const p: Record<string, string> = { limit: "100" };
    const f = filtersRef.current;
    if (f.endpoint) p.endpoint = f.endpoint;
    if (f.method) p.method = f.method;
    if (f.status) p.status = f.status;
    if (f.search) p.search = f.search;
    return p;
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api.list(params());
      setItems(r.items);
      setTotal(r.total);
      setCursor(r.nextCursor);
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [params]);

  useEffect(() => {
    api.info().then(setInfo, (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    const t = setTimeout(load, search ? 200 : 0);
    return () => clearTimeout(t);
  }, [endpoint, method, status, search, load]);

  // Live updates. Reconnects with backoff if the CLI restarts.
  useEffect(() => {
    let ws: WebSocket | undefined;
    let retry = 500;
    let closed = false;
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
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data as string) as {
          type: string;
          summary?: RequestSummary;
          id?: string;
        };
        if (
          msg.type === "saved" ||
          msg.type === "updated" ||
          msg.type === "deleted" ||
          msg.type === "cleared"
        )
          void load();
      };
    };
    connect();
    return () => {
      closed = true;
      ws?.close();
    };
  }, [load]);

  const select = async (id: string) => {
    if (compare && !compare.b && compare.a !== id) return setCompare({ a: compare.a, b: id });
    setCompare(undefined);
    try {
      setSelected(await api.get(id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const loadMore = async () => {
    if (!cursor) return;
    const r = await api.list({ ...params(), before: cursor });
    setItems((cur) => [...cur, ...r.items]);
    setCursor(r.nextCursor);
  };

  const endpointCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i.endpoint, (m.get(i.endpoint) ?? 0) + 1);
    return m;
  }, [items]);

  return (
    <div className={`app${collapsed ? " collapsed" : ""}`}>
      <header className="topbar">
        <button
          className="icon-btn hide-sm"
          onClick={toggleSidebar}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          title={`${collapsed ? "Expand" : "Collapse"} sidebar ( [ )`}
        >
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
            <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
            <path d="M9.5 4.5v15" />
          </svg>
        </button>
        <div className="brand">
          <div className="logo" aria-hidden>
            <svg width="14" height="14" viewBox="0 0 32 32">
              <path
                d="M5 9.5 11 24l5-9 5 9 6-14.5"
                fill="none"
                stroke="#fff"
                strokeWidth="3.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          WebhookLab <small>OJ Labs</small>
        </div>
        <div className="spacer" />
        {info && (
          <span className="pill mono hide-sm" title="Capture URL">
            {info.captureUrl || "capture disabled"}
          </span>
        )}
        <span className="pill">
          <span className={`dot${live ? " live" : ""}`} />
          {live ? "Live" : "Offline"}
        </span>
        <span className="pill hide-sm">{total} requests</span>
      </header>
      <div className="layout">
        <nav className="sidebar" aria-label="Endpoints">
          <h3 className="label">Endpoints</h3>
          <button
            className={`nav-item${endpoint === "" ? " active" : ""}`}
            onClick={() => setEndpoint("")}
            aria-current={endpoint === "" ? "page" : undefined}
            title={collapsed ? `All requests (${total})` : undefined}
          >
            <span className="mark" aria-hidden="true">
              <svg
                className="icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4 6.5h16M4 12h16M4 17.5h16" />
              </svg>
            </span>
            <span className="label">All requests</span>
            <span className="count">{total}</span>
          </button>
          {info?.endpoints.map((e) => {
            const target = e.forward ? e.forward : `mock ${e.status}`;
            return (
              <button
                key={e.name}
                className={`nav-item endpoint${endpoint === e.name ? " active" : ""}`}
                onClick={() => setEndpoint(e.name)}
                aria-current={endpoint === e.name ? "page" : undefined}
                title={`${e.name}\n${e.path} → ${target}${e.signature ? `\nsignature: ${e.signature}` : ""}`}
              >
                <span className="mark monogram" aria-hidden="true">
                  {e.name.slice(0, 2)}
                </span>
                <span className="label endpoint-text">
                  <span className="endpoint-name">
                    {e.name}
                    {e.signature && <span className="tag sig-tag">{e.signature}</span>}
                  </span>
                  <span className="endpoint-meta mono">{e.path}</span>
                  <span className="endpoint-meta mono">→ {target}</span>
                </span>
                <span className="count">{endpointCounts.get(e.name) ?? 0}</span>
              </button>
            );
          })}
          {info && (
            <div className="sidebar-footer label">
              <h3>Retention</h3>
              <div className="endpoint-meta">
                {info.persist
                  ? `${info.retention.maxRequests} requests · ${info.retention.maxAgeHours}h`
                  : "in memory only"}
              </div>
            </div>
          )}
        </nav>
        <section className="list" aria-label="Requests">
          <div className="filters">
            <input
              className="input"
              placeholder="Search path, headers, body…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search"
            />
            <select value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Method">
              <option value="">Method</option>
              {["POST", "PUT", "PATCH", "GET", "DELETE"].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
              <option value="">Status</option>
              {["2xx", "3xx", "4xx", "5xx"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="rows">
            {error && (
              <div className="notice err" style={{ margin: 10 }}>
                {error}
              </div>
            )}
            {items.length === 0 && !error && (
              <div className="empty">
                <div>
                  No requests yet.
                  <br />
                  Send one to <code>{info?.captureUrl ?? "the capture URL"}</code>
                </div>
              </div>
            )}
            {items.map((s) => (
              <div
                key={s.id}
                className={`row${selected?.id === s.id && !compare ? " selected" : ""}${compare?.a === s.id || compare?.b === s.id ? " compare" : ""}`}
                onClick={() => select(s.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === "Enter" && select(s.id)}
              >
                <span className="method">{s.method}</span>
                <span className="path">
                  {s.path}
                  {s.kind === "replay" && <span className="tag replay">replay</span>}
                  {s.signatureValid === false && <span className="tag bad">sig</span>}
                </span>
                <span className="meta">
                  <span className={statusClass(s.status)}>{s.status ?? "—"}</span> ·{" "}
                  {ms(s.durationMs)}
                </span>
                <span className="preview">{s.preview || "(empty body)"}</span>
                <span className="meta" style={{ gridColumn: "3" }}>
                  {timeAgo(s.receivedAt)}
                </span>
              </div>
            ))}
            {cursor && (
              <div style={{ padding: 10 }}>
                <button className="btn" style={{ width: "100%" }} onClick={loadMore}>
                  Load older requests
                </button>
              </div>
            )}
          </div>
        </section>
        <main className="detail">
          {compare?.b ? (
            <CompareView a={compare.a} b={compare.b} onClose={() => setCompare(undefined)} />
          ) : selected ? (
            <Detail
              req={selected}
              info={info}
              compareWith={compare?.a}
              onCompare={() => setCompare({ a: selected.id })}
              onReplayed={(r) => setSelected(r)}
              onDelete={async () => {
                await api.remove(selected.id);
                setSelected(undefined);
              }}
            />
          ) : (
            <div className="empty">
              <div>
                {compare
                  ? "Select a second request to compare."
                  : "Select a request to inspect its headers, payload and response."}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
