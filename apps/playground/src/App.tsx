import { useEffect, useMemo, useState } from "react";
import { createPermissionEngine, isOwner, type Decision } from "@oj-labs/permissionkit";
import { analyzeSql, statusFor, type Dialect, type Finding } from "@oj-labs/migrateguard/browser";

const DEFAULT_ROLES = `{
  "viewer": { "permissions": ["posts.read", "comments.read"] },
  "author": { "permissions": ["posts.create", "comments.create"], "inherits": ["viewer"] },
  "editor": { "permissions": ["posts.update", "posts.publish"], "inherits": ["author"] },
  "admin":  { "permissions": ["posts.*", "comments.*", "users.*"], "inherits": ["editor"] },
  "suspended": { "deny": ["posts.*", "comments.*"] }
}`;

const PRESETS: Record<string, { subject: string; action: string; resource: string }> = {
  "Author edits own post": {
    subject: '{ "id": "u_42", "roles": ["author"] }',
    action: "posts.update",
    resource: '{ "type": "post", "id": "p_1", "authorId": "u_42" }',
  },
  "Author edits someone else's post": {
    subject: '{ "id": "u_42", "roles": ["author"] }',
    action: "posts.update",
    resource: '{ "type": "post", "id": "p_2", "authorId": "u_7" }',
  },
  "Suspended admin": {
    subject: '{ "id": "u_1", "roles": ["admin", "suspended"] }',
    action: "posts.delete",
    resource: "{}",
  },
  "Explicit deny": {
    subject: '{ "id": "u_9", "roles": ["editor"], "deny": ["posts.publish"] }',
    action: "posts.publish",
    resource: "{}",
  },
  "Unknown role": {
    subject: '{ "id": "u_3", "roles": ["superuser"] }',
    action: "posts.read",
    resource: "{}",
  },
};

const DEFAULT_SQL = `-- Paste a migration. Everything runs in your browser.
ALTER TABLE users ADD COLUMN tenant_id bigint NOT NULL;
CREATE INDEX users_tenant_idx ON users (tenant_id);
ALTER TABLE orders ALTER COLUMN total TYPE numeric(12, 2);
ALTER TABLE users DROP COLUMN legacy_code;`;

function parse<T>(text: string, label: string): { value?: T; error?: string } {
  try {
    return { value: JSON.parse(text) as T };
  } catch (e) {
    return { error: `${label}: ${(e as Error).message}` };
  }
}

function PermissionPlayground() {
  const [roles, setRoles] = useState(DEFAULT_ROLES);
  const [subject, setSubject] = useState(PRESETS["Author edits own post"]!.subject);
  const [action, setAction] = useState("posts.update");
  const [resource, setResource] = useState(PRESETS["Author edits own post"]!.resource);
  const [decision, setDecision] = useState<Decision>();
  const [matrix, setMatrix] = useState<Array<{ role: string; results: boolean[] }>>([]);

  const built = useMemo(() => {
    const r = parse<Record<string, never>>(roles, "Roles");
    if (r.error) return { error: r.error };
    try {
      return {
        engine: createPermissionEngine({
          roles: r.value,
          policies: [
            {
              name: "edit-own-post",
              action: ["posts.update", "posts.delete"],
              condition: isOwner("authorId"),
              description: "Authors may edit and delete their own posts",
            },
          ],
        }),
      };
    } catch (e) {
      return {
        error: `${(e as Error).message}${(e as { hint?: string }).hint ? `\n${(e as { hint?: string }).hint}` : ""}`,
      };
    }
  }, [roles]);

  const s = parse<Record<string, unknown>>(subject, "Subject");
  const res = parse<Record<string, unknown>>(resource || "{}", "Resource");
  const inputError = built.error ?? s.error ?? res.error;
  const matrixActions = [
    "posts.read",
    "posts.create",
    "posts.update",
    "posts.publish",
    "posts.delete",
    "users.delete",
  ];

  useEffect(() => {
    if (!built.engine || s.error || res.error) return;
    const resourceValue = res.value && Object.keys(res.value).length ? res.value : undefined;
    void built.engine
      .check({ subject: s.value as never, action, resource: resourceValue })
      .then(setDecision);
    const roleNames = built.engine.snapshot().roles.map((r) => r.name);
    void Promise.all(
      roleNames.map(async (role) => ({
        role,
        results: await Promise.all(
          matrixActions.map((a) =>
            built.engine!.can({ subject: { id: "matrix", roles: [role] }, action: a }),
          ),
        ),
      })),
    ).then(setMatrix);
  }, [built, subject, action, resource]);

  return (
    <>
      <div className="stack">
        <div className="card">
          <h2>
            Roles <span>JSON · validated by the real engine</span>
          </h2>
          <textarea
            className="code"
            rows={9}
            value={roles}
            onChange={(e) => setRoles(e.target.value)}
            spellCheck={false}
            aria-label="Roles"
          />
        </div>
        <div className="card">
          <h2>Request</h2>
          <div className="presets">
            {Object.keys(PRESETS).map((p) => (
              <button
                key={p}
                className="chip"
                onClick={() => {
                  const v = PRESETS[p]!;
                  setSubject(v.subject);
                  setAction(v.action);
                  setResource(v.resource);
                }}
              >
                {p}
              </button>
            ))}
          </div>
          <div className="row" style={{ gap: 0 }}>
            <div>
              <h2 style={{ borderTop: 0 }}>Subject</h2>
              <textarea
                className="code"
                rows={4}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                spellCheck={false}
                aria-label="Subject"
              />
            </div>
            <div style={{ borderLeft: "1px solid var(--border)" }}>
              <h2>Resource</h2>
              <textarea
                className="code"
                rows={4}
                value={resource}
                onChange={(e) => setResource(e.target.value)}
                spellCheck={false}
                aria-label="Resource"
              />
            </div>
          </div>
          <h2 style={{ borderTop: "1px solid var(--border)" }}>Action</h2>
          <div style={{ padding: "10px 14px" }}>
            <input
              className="mono"
              style={{
                width: "100%",
                height: 32,
                border: "1px solid var(--border)",
                borderRadius: 6,
                padding: "0 10px",
                background: "var(--bg)",
              }}
              value={action}
              onChange={(e) => setAction(e.target.value)}
              aria-label="Action"
            />
          </div>
        </div>
      </div>
      <div className="stack">
        <div className="card">
          <h2>Decision</h2>
          {inputError ? (
            <div className="err">{inputError}</div>
          ) : (
            decision && (
              <div className="decision">
                <div className={`verdict ${decision.allowed ? "allow" : "deny"}`}>
                  <span className="badge">{decision.allowed ? "✓" : "✕"}</span>
                  {decision.allowed ? "Allowed" : "Denied"}
                </div>
                <div className="kv">
                  <div className="k">reason</div>
                  <div className="mono">{decision.reason}</div>
                  <div className="k">matched role</div>
                  <div className="mono">{decision.matched?.role ?? "—"}</div>
                  <div className="k">matched pattern</div>
                  <div className="mono">{decision.matched?.pattern ?? "—"}</div>
                  <div className="k">matched policy</div>
                  <div className="mono">{decision.matched?.policy ?? "—"}</div>
                  <div className="k">cached</div>
                  <div className="mono">{String(decision.cached)}</div>
                  {decision.error && (
                    <>
                      <div className="k">error</div>
                      <div className="mono">{decision.error}</div>
                    </>
                  )}
                  <div className="k">evaluated in</div>
                  <div className="mono">{decision.durationMs.toFixed(3)} ms</div>
                </div>
              </div>
            )
          )}
        </div>
        <div className="card">
          <h2>
            Role matrix <span>unconditional permissions</span>
          </h2>
          <div style={{ overflowX: "auto" }}>
            <table className="matrix">
              <thead>
                <tr>
                  <th>role</th>
                  {matrixActions.map((a) => (
                    <th key={a}>
                      {a.replace("posts.", "")}
                      {a.startsWith("users") ? " (users)" : ""}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.map((m) => (
                  <tr key={m.role}>
                    <td>{m.role}</td>
                    {m.results.map((r, i) => (
                      <td key={i} className={r ? "yes" : "no"}>
                        {r ? "●" : "·"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}

function MigrationPlayground() {
  const [sql, setSql] = useState(DEFAULT_SQL);
  const [dialect, setDialect] = useState<Dialect>("postgres");
  const [findings, setFindings] = useState<Finding[]>([]);
  useEffect(() => {
    const t = setTimeout(
      () => void analyzeSql(sql, { dialect, path: "migration.sql" }).then(setFindings),
      150,
    );
    return () => clearTimeout(t);
  }, [sql, dialect]);
  const status = statusFor(findings, "error");
  return (
    <>
      <div className="card">
        <h2>
          Migration{" "}
          <select
            value={dialect}
            onChange={(e) => setDialect(e.target.value as Dialect)}
            aria-label="Dialect"
          >
            <option value="postgres">PostgreSQL</option>
            <option value="mysql">MySQL</option>
            <option value="sqlite">SQLite</option>
          </select>
        </h2>
        <textarea
          className="code"
          style={{ minHeight: 420 }}
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          spellCheck={false}
          aria-label="SQL"
        />
      </div>
      <div className="card">
        <h2>
          Findings <span>{findings.length}</span>
        </h2>
        <div
          className="status"
          style={{
            color:
              status === "fail" ? "var(--err)" : status === "review" ? "var(--warn)" : "var(--ok)",
          }}
        >
          {status === "fail" ? "FAILED" : status === "review" ? "REVIEW REQUIRED" : "PASS"}
        </div>
        {findings.map((f, i) => (
          <div className="finding" key={i}>
            <div className="h">
              <span className={`sev ${f.severity}`}>{f.severity}</span>
              <strong className="mono">{f.ruleId}</strong>
              <span className="mono" style={{ color: "var(--faint)" }}>
                line {f.line}
              </span>
              {f.confidence === "heuristic" && (
                <span style={{ color: "var(--faint)", fontSize: 12 }}>heuristic</span>
              )}
            </div>
            <div>{f.message}</div>
            <div className="fix">{f.remediation}</div>
          </div>
        ))}
      </div>
    </>
  );
}

export function App() {
  const [tab, setTab] = useState<"permissions" | "migrations">(() =>
    location.hash === "#migrations" ? "migrations" : "permissions",
  );
  useEffect(() => void history.replaceState(null, "", `#${tab}`), [tab]);
  return (
    <>
      <header className="top">
        <div className="brand">
          <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#0f766e" />
            <circle cx="12" cy="16" r="5.2" fill="none" stroke="#fff" strokeWidth="2.6" />
            <path
              d="M21.5 10.5v8.2a3.3 3.3 0 0 1-5.6 2.4"
              fill="none"
              stroke="#fff"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
          </svg>
          OJ Labs Playground <small>runs entirely in your browser</small>
        </div>
        <div className="seg" role="tablist">
          <button
            role="tab"
            aria-selected={tab === "permissions"}
            className={tab === "permissions" ? "on" : ""}
            onClick={() => setTab("permissions")}
          >
            PermissionKit
          </button>
          <button
            role="tab"
            aria-selected={tab === "migrations"}
            className={tab === "migrations" ? "on" : ""}
            onClick={() => setTab("migrations")}
          >
            MigrateGuard
          </button>
        </div>
        <span className="note">
          The real engines, compiled for the browser. No server, no mock responses.
        </span>
      </header>
      <main>{tab === "permissions" ? <PermissionPlayground /> : <MigrationPlayground />}</main>
    </>
  );
}
