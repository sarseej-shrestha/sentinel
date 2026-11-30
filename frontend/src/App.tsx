import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileSearch,
  History as HistoryIcon,
  Layers,
  LineChart,
  Package,
  PanelLeft,
  SunMoon,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
  X,
} from "lucide-react";
import { Sources, type Target } from "./Sources";
import {
  Chat,
  type ChatCitation,
  type MapContext,
  type PublishedContext,
  type WorkspaceAction,
} from "./Chat";
import { PublishedData } from "./PublishedData";
import { MapWorkspace } from "./MapImport";
import { api, ApiError } from "./api";
import { runStudyAnalysis, type StudyMode } from "./mockAiService";
import { readSession, writeSession } from "./drafts";
import type {
  Action,
  Analysis,
  Catalog,
  Evidence,
  History,
  Kind,
  Row,
  Task,
} from "./types";

const tasks: {
  kind: Kind;
  title: string;
  short: string;
  description: string;
  icon: typeof Truck;
}[] = [
  {
    kind: "supplier_delay",
    title: "Supplier late deliveries",
    short: "Late deliveries",
    description:
      "Compare observed delivery performance within an explicit historical period.",
    icon: Truck,
  },
  {
    kind: "stockout",
    title: "Inventory coverage",
    short: "Inventory coverage",
    description:
      "Find inventory positions with fewer days of coverage than your review threshold.",
    icon: Package,
  },
  {
    kind: "forecast",
    title: "Demand forecast",
    short: "Demand forecast",
    description:
      "Compare a 14-day point forecast with the seasonal-naïve baseline.",
    icon: LineChart,
  },
  {
    kind: "supplier_risk",
    title: "Supplier investigation",
    short: "Supplier investigation",
    description:
      "Inspect observed performance, review drivers and the evidence behind a supplier flag.",
    icon: Search,
  },
  {
    kind: "what_if",
    title: "Demand-increase simulation",
    short: "What-if simulation",
    description:
      "Explore a demand increase while holding inventory and replenishment constant.",
    icon: SlidersHorizontal,
  },
];
const defaults: Record<Kind, Task> = {
  supplier_delay: {
    kind: "supplier_delay",
    start_date: "2026-08-01",
    end_date: "2026-08-31",
  },
  stockout: { kind: "stockout", horizon_days: 14 },
  forecast: { kind: "forecast", product_id: "P1", warehouse_id: "W3" },
  supplier_risk: { kind: "supplier_risk", supplier_id: "S1" },
  what_if: { kind: "what_if", warehouse_id: "W3", increase_percent: 15 },
};
const labels: Record<string, string> = {
  supplier_id: "Supplier",
  supplier_name: "Name",
  product_id: "Product",
  warehouse_id: "Warehouse",
  late_delivery_rate: "Late deliveries (%)",
  evaluable_shipments: "Evaluable deliveries",
  excluded_shipments: "Excluded deliveries",
  included_shipments: "Period deliveries",
  days_of_cover: "Coverage (days)",
  on_hand: "Stock (units)",
  avg_daily_demand: "Daily demand (units/day)",
  review_level: "Review level",
  review_reasons: "Review drivers",
  scenario_daily_demand: "Scenario demand (units/day)",
  scenario_days_of_cover: "Scenario coverage (days)",
  demand_date: "Date",
  units: "Demand (units)",
  source_record_id: "Source record",
  inventory_date: "Inventory date",
  history_days: "History (days)",
  missing_or_invalid_shipments: "Excluded deliveries",
  recent_delay_events: "Recent delay events",
  data_quality_flag: "Quality",
  excluded_demand_count: "Excluded demand rows",
  forecast: "Forecast (units/day)",
  baseline: "Baseline (units/day)",
  date: "Date",
};
function display(value: unknown, key = ""): string {
  if (value === null || value === undefined) return "Unavailable";
  if (typeof value === "number")
    return key === "late_delivery_rate"
      ? (value * 100).toFixed(1) + "%"
      : Number.isInteger(value)
        ? value.toLocaleString()
        : value.toFixed(2);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
function resultLead(
  result: Analysis,
  kind: Kind,
): { title: string; detail: string } {
  const first = result.rows[0] ?? {};
  if (kind === "supplier_delay") {
    const supplier =
      first.supplier_name ?? result.task?.supplier_id ?? "All suppliers";
    return {
      title:
        result.rows.length === 1
          ? `${display(first.late_shipments)} late / ${display(first.evaluable_shipments)} evaluable`
          : `${result.rows.length} supplier results`,
      detail: `${supplier} · ${result.task?.start_date} through ${result.task?.end_date} · completed deliveries by promised date`,
    };
  }
  if (kind === "stockout")
    return {
      title: `${result.rows.length} positions below ${result.task?.horizon_days} days`,
      detail: `Stock coverage estimate · inventory and recent observed demand through ${result.reference_date}`,
    };
  if (kind === "forecast")
    return {
      title: `14-day demand forecast`,
      detail: `${result.task?.product_id} at ${result.task?.warehouse_id} · ${result.forecast_context?.prediction_start} through ${result.forecast_context?.prediction_end} · units per day`,
    };
  if (kind === "what_if")
    return {
      title: `Demand +${result.task?.increase_percent}% at ${result.task?.warehouse_id}`,
      detail: `Estimated coverage with stock fixed · ${result.rows.length} products`,
    };
  return {
    title: `${first.supplier_name ?? result.task?.supplier_id ?? "Supplier"} · ${first.review_level ?? "review"}`,
    detail: `Observed supplier performance and review rules · reference ${result.reference_date}`,
  };
}
function Table({
  rows,
  columns,
  caption,
}: {
  rows: Row[];
  columns?: string[];
  caption: string;
}) {
  const keys = columns ?? [...new Set(rows.flatMap(Object.keys))];
  return (
    <div
      className="table-scroll"
      tabIndex={0}
      role="region"
      aria-label={caption}
    >
      <table>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {keys.map((k) => (
              <th scope="col" key={k}>
                {labels[k] ?? k.replaceAll("_", " ")}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {keys.map((k) => (
                <td key={k}>{display(row[k], k)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Alert({ children }: { children: React.ReactNode }) {
  return (
    <div className="alert" role="alert">
      <Activity size={18} />
      <span>{children}</span>
    </div>
  );
}
function interpretation(task: Task) {
  switch (task.kind) {
    case "supplier_delay":
      return `${task.supplier_id ?? "All suppliers"} · ${task.start_date} through ${task.end_date}, inclusive · promised-date lateness rate`;
    case "stockout":
      return `All inventory positions · coverage below ${task.horizon_days} days · latest snapshot`;
    case "forecast":
      return `${task.product_id} at ${task.warehouse_id} · next 14 daily demand estimates · seasonal baseline`;
    case "supplier_risk":
      return `${task.supplier_id} · observed deliveries · transparent review rules and experimental model context`;
    case "what_if":
      return `${task.warehouse_id} · increase demand by ${task.increase_percent}% · stock and replenishment unchanged`;
  }
}
function ForecastChart({
  forecast,
}: {
  forecast: NonNullable<Analysis["forecast"]>;
}) {
  const points = forecast.points;
  const coincident = points.every((p) => p.forecast === p.baseline);
  const allZero = coincident && points.every((p) => p.forecast === 0);
  const max = allZero
    ? 1
    : Math.max(1, ...points.flatMap((p) => [p.forecast, p.baseline])) * 1.15;
  const x = (i: number) => 48 + (i * 520) / (points.length - 1),
    y = (v: number) => 200 - (v / max) * 150;
  const path = (key: "forecast" | "baseline") =>
    points.map((p, i) => `${x(i)},${y(p[key])}`).join(" ");
  return (
    <>
      <div className="chart-legend">
        <span>
          <i className="cyan" />
          Point forecast
        </span>
        <span>
          <i className="amber" />
          Seasonal-naïve baseline
        </span>
      </div>
      {coincident && (
        <p className="fine">
          {allZero
            ? "Both series are zero throughout and overlap on the zero line."
            : "The point forecast and seasonal baseline overlap at every date."}
        </p>
      )}
      <svg
        className="forecast-chart"
        viewBox="0 0 600 250"
        role="img"
        aria-label="Fourteen-day demand forecast and seasonal-naïve baseline. Exact values are available in the table below."
      >
        <text x="48" y="22">
          Units per day
        </text>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line
              x1="48"
              y1={y(t * max)}
              x2="570"
              y2={y(t * max)}
              className="grid-line"
            />
            <text x="8" y={y(t * max) + 4}>
              {allZero
                ? t.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")
                : Math.round(t * max)}
            </text>
          </g>
        ))}
        <polyline points={path("baseline")} className="baseline-line" />
        <polyline points={path("forecast")} className="forecast-line" />
        {[0, 6, 13].map((i) => (
          <text
            key={i}
            x={x(i)}
            y="229"
            textAnchor={i === 0 ? "start" : i === 13 ? "end" : "middle"}
          >
            {points[i].date.slice(5)}
          </text>
        ))}
      </svg>
      <details>
        <summary>View forecast data table</summary>
        <Table
          rows={points}
          columns={["date", "forecast", "baseline"]}
          caption="Daily forecast and baseline, in units per day"
        />
      </details>
    </>
  );
}
function ScenarioChart({ rows }: { rows: Row[] }) {
  const max = Math.max(...rows.map((r) => Number(r.days_of_cover) || 0), 1);
  return (
    <div className="scenario-chart">
      <div className="chart-legend">
        <span>
          <i className="cyan" />
          Baseline coverage
        </span>
        <span>
          <i className="amber" />
          Scenario coverage
        </span>
      </div>
      {rows.map((r, i) => (
        <div className="comparison" key={i}>
          <strong>{String(r.product_id)}</strong>
          <div>
            <div
              className="bar cyan"
              style={{ width: `${(Number(r.days_of_cover) / max) * 100}%` }}
            />
            <div
              className="bar amber"
              style={{
                width: `${(Number(r.scenario_days_of_cover) / max) * 100}%`,
              }}
            />
          </div>
          <span>
            {display(r.days_of_cover)} → {display(r.scenario_days_of_cover)}{" "}
            days
          </span>
        </div>
      ))}
    </div>
  );
}
function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    element?.showModal();
    return () => {
      element?.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog ref={ref} onCancel={onClose} aria-label={title}>
      <div className="dialog-heading">
        <h2>{title}</h2>
        <button
          className="icon-button"
          onClick={onClose}
          aria-label="Close dialog"
        >
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}
function EvidenceDialog({
  id,
  targets,
  reviewTargetId,
  unresolvedReviewTarget,
  onClose,
}: {
  id: string;
  targets: Target[];
  reviewTargetId?: string | null;
  unresolvedReviewTarget: boolean;
  onClose: () => void;
}) {
  const [page, setPage] = useState<Evidence | null>(null),
    [offset, setOffset] = useState(0),
    [requestSequence, setRequestSequence] = useState(0),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api<Evidence>(
      `/evidence/${id}?offset=${offset}&limit=25`,
      undefined,
      controller.signal,
    )
      .then(setPage)
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, offset, requestSequence]);
  function requestPage(next: number) {
    if (loading) return;
    setOffset(next);
    setRequestSequence((value) => value + 1);
  }
  return (
    <Dialog title="Inspect source evidence" onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      {error && (
        <button onClick={() => requestPage(offset)}>Retry evidence page</button>
      )}
      {loading && (
        <p role="status">Verifying the snapshot and retrieving source rows…</p>
      )}
      {page && (
        <>
          <div className="verified">
            <ShieldCheck size={18} /> Snapshot integrity verified
          </div>
          <p className="muted">
            Reference date {page.reference_date} · {page.included_count} result
            rows · {page.excluded_count} excluded source observations
          </p>
          {page.truncated && (
            <Alert>
              This result reached the query cap. Do not treat it as complete
              evidence.
            </Alert>
          )}
          <Table
            rows={page.rows}
            caption="Saved query-result rows and lineage references"
          />
          <div className="pagination">
            <button
              aria-disabled={loading || page.offset === 0}
              onClick={() => {
                if (page.offset > 0) requestPage(Math.max(0, page.offset - 25));
              }}
            >
              <ChevronLeft size={16} /> Previous
            </button>
            <span aria-live="polite">
              {page.total ? page.offset + 1 : 0}–
              {Math.min(page.offset + 25, page.total)} of {page.total}
            </span>
            <button
              aria-disabled={loading || page.offset + 25 >= page.total}
              onClick={() => {
                if (page.offset + 25 < page.total)
                  requestPage(page.offset + 25);
              }}
            >
              Next <ChevronRight size={16} />
            </button>
          </div>
          <Sources
            evidenceId={id}
            targets={targets}
            reviewTargetId={reviewTargetId}
            unresolvedReviewTarget={unresolvedReviewTarget}
          />
          <details>
            <summary>Provenance and query details</summary>
            <dl>
              <dt>Dataset fingerprint</dt>
              <dd className="hash">{page.dataset_fingerprint}</dd>
              <dt>Evidence ID</dt>
              <dd className="hash">{page.id}</dd>
              <dt>Configuration versions</dt>
              <dd>
                <pre>{JSON.stringify(page.versions, null, 2)}</pre>
              </dd>
              <dt>Verified query and parameters</dt>
              <dd>
                <pre>
                  {page.sql}
                  {"\n"}
                  {JSON.stringify(page.parameters, null, 2)}
                </pre>
              </dd>
            </dl>
          </details>
          <p className="fine">
            Local hashes detect changes to stored snapshots. They do not
            establish independent authenticity.
          </p>
        </>
      )}
    </Dialog>
  );
}
function Review({
  analysis,
  existing,
  onSaved,
  onSelectionChange,
  proposedNote,
}: {
  analysis: Analysis;
  existing?: Action;
  onSaved: () => void;
  onSelectionChange: (id: string) => void;
  proposedNote?: string;
}) {
  const draftKey = existing?.id ?? analysis.analysis_id;
  const cached = readSession<{
    selected: string;
    text: string;
    reviewer: string;
    action?: Action;
    retry?: { signature: string; key: string };
  } | null>("draft:" + draftKey, null);
  const [selected, setSelected] = useState(
      existing?.recommendation_id ??
        cached?.action?.recommendation_id ??
        cached?.selected ??
        "",
    ),
    [text, setText] = useState(cached?.text ?? existing?.text ?? ""),
    [reviewer, setReviewer] = useState(
      cached?.reviewer ?? existing?.reviewer ?? "",
    ),
    [action, setAction] = useState<Action | undefined>(
      existing ?? cached?.action,
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState<"approve" | "reject" | null>(null);
  const [discard, setDiscard] = useState(false),
    [conflict, setConflict] = useState(false),
    [storageError, setStorageError] = useState(false),
    [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const retry = useRef<{ signature: string; key: string } | null>(
    cached?.retry ?? null,
  );
  const pendingStatus = useRef<HTMLSpanElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const focusAfterSave = useRef<"pending" | "retry" | null>(null);
  const final = action && action.state !== "pending";
  const dirty = !!action && text !== action.text;
  useEffect(() => {
    if (busy || !focusAfterSave.current) return;
    if (focusAfterSave.current === "pending") pendingStatus.current?.focus();
    else saveButton.current?.focus();
    focusAfterSave.current = null;
  }, [busy, action, error]);
  useEffect(() => onSelectionChange(selected), [selected, onSelectionChange]);
  useEffect(() => {
    const value = { selected, text, reviewer, action, retry: retry.current };
    const ok = writeSession("draft:" + draftKey, value);
    if (action) writeSession("draft:" + action.id, value);
    setStorageError(!ok);
  }, [selected, text, reviewer, action, draftKey]);
  useEffect(() => {
    if (!(action ? text !== action.text : !!text.trim())) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [text, action]);
  async function checkSaved() {
    if (!action) return;
    try {
      setAction(await api<Action>("/proposals/" + action.id));
      setConflict(false);
      setError(
        "Saved revision refreshed. Your local note was preserved; review before saving.",
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function submit(decision?: "edit" | "approve" | "reject") {
    setBusy(true);
    setError("");
    const endpoint = action
      ? `/proposals/${action.id}/decisions`
      : "/proposals";
    const payload = action
      ? {
          decision,
          reviewer,
          expected_revision: action.revision,
          ...(decision === "edit" ? { text } : {}),
        }
      : {
          analysis_id: analysis.analysis_id,
          recommendation_id: selected,
          reviewer,
          text,
        };
    const signature = JSON.stringify([endpoint, payload]);
    if (retry.current?.signature !== signature)
      retry.current = { signature, key: crypto.randomUUID() };
    writeSession("draft:" + draftKey, {
      selected,
      text,
      reviewer,
      action,
      retry: retry.current,
    });
    try {
      const saved = await api<Action>(endpoint, {
        ...payload,
        key: retry.current.key,
      });
      setAction(saved);
      setText(saved.text);
      retry.current = null;
      onSaved();
      setConfirm(null);
      if (!decision || decision === "edit") focusAfterSave.current = "pending";
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      if (!decision) focusAfterSave.current = "retry";
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="review-section">
      <div className="section-title">
        <ClipboardCheck size={19} />
        <h3>Human review</h3>
        <span className="tag">Simulation only</span>
      </div>
      <p className="muted">
        Choose exactly what to review. A saved draft stays pending until you
        explicitly approve or reject it.
      </p>
      {error && <Alert>{error}</Alert>}
      {proposedNote && !final && (
        <div className="panel">
          <p>Proposed assistant note</p>
          <p>{proposedNote}</p>
          <button
            type="button"
            disabled={busy || dirty}
            onClick={() => setText(proposedNote)}
          >
            Use proposed wording
          </button>
          {dirty && (
            <p>
              Save or revert your current edits before applying the proposed
              wording.
            </p>
          )}
        </div>
      )}
      {storageError && (
        <Alert>
          Browser session storage is unavailable. Keep this page open and save
          your draft before leaving.
        </Alert>
      )}
      {conflict && <button onClick={checkSaved}>Check saved revision</button>}
      {final && text !== action.text && (
        <Alert>
          Your local note is unsaved and is not part of this final decision.
          Committed note: {action.text}
        </Alert>
      )}
      <p className="fine">
        Unsaved notes are retained in this browser tab's session where storage
        is available. Closing the tab or clearing browser data may remove them.
      </p>
      {!action && (
        <label>
          Recommendation
          <select
            aria-label="Recommendation"
            value={selected}
            onChange={(e) => {
              const next = e.target.value;
              const suggested =
                analysis.recommendations.find((r) => r.id === selected)?.text ??
                "";
              if (next !== selected && text.trim() && text !== suggested) {
                setPendingSelection(next);
                return;
              }
              setSelected(next);
              onSelectionChange(next);
              setText(
                analysis.recommendations.find((r) => r.id === next)?.text ?? "",
              );
            }}
          >
            <option value="">Choose a recommendation</option>
            {analysis.recommendations.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} — {r.text}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Reviewer name
        <input
          value={reviewer}
          maxLength={100}
          disabled={!!final || busy}
          onChange={(e) => setReviewer(e.target.value)}
          placeholder="Your name"
          autoComplete="name"
        />
      </label>
      <label>
        Review note
        <textarea
          value={text}
          maxLength={2000}
          rows={3}
          disabled={!!final || busy}
          onChange={(e) => setText(e.target.value)}
          placeholder="Select a recommendation, then edit your review note."
        />
      </label>
      <p className="fine">
        Reviewer names are local attribution, not authenticated identities. No
        orders, inventory or suppliers will be changed.
      </p>
      {pendingSelection !== null && (
        <Dialog
          title="Discard unsaved note?"
          onClose={() => setPendingSelection(null)}
        >
          <p>
            Your current note has not been saved. Switching recommendations
            replaces it with the next recommendation’s suggested text.
          </p>
          <button onClick={() => setPendingSelection(null)}>Keep note</button>
          <button
            onClick={() => {
              setSelected(pendingSelection);
              onSelectionChange(pendingSelection);
              setText(
                analysis.recommendations.find((r) => r.id === pendingSelection)
                  ?.text ?? "",
              );
              setPendingSelection(null);
            }}
          >
            Discard note and switch
          </button>
        </Dialog>
      )}
      {discard && (
        <Dialog
          title="Discard unsaved edits?"
          onClose={() => setDiscard(false)}
        >
          <p>
            This restores the saved pending revision. It does not undo a
            committed decision.
          </p>
          <button onClick={() => setDiscard(false)}>Keep editing</button>
          <button
            onClick={() => {
              setText(action?.text ?? "");
              setDiscard(false);
            }}
          >
            Discard unsaved edits
          </button>
        </Dialog>
      )}
      {final ? (
        <div className="verified" role="status">
          <Check size={18} />
          {action.state === "approved_simulation"
            ? "Simulation approved"
            : "Simulation rejected"}{" "}
          · revision {action.revision}. This decision is final.
        </div>
      ) : (
        <div className="actions">
          {!action ? (
            <button
              ref={saveButton}
              className="primary"
              disabled={busy || !selected || !text.trim() || !reviewer.trim()}
              onClick={() => submit()}
            >
              {busy ? "Saving draft…" : "Save pending draft"}
            </button>
          ) : (
            <>
              <span
                ref={pendingStatus}
                className="tag"
                role="status"
                tabIndex={-1}
              >
                Pending · revision {action.revision}
              </span>
              <button
                disabled={busy || !dirty}
                onClick={() => setDiscard(true)}
              >
                Revert draft
              </button>
              <button
                disabled={busy || !dirty || !text.trim() || !reviewer.trim()}
                onClick={() => submit("edit")}
              >
                Save edits
              </button>
              <button
                disabled={busy || dirty || !reviewer.trim()}
                onClick={() => setConfirm("reject")}
              >
                Reject simulation
              </button>
              <button
                className="primary"
                disabled={busy || dirty || !reviewer.trim()}
                onClick={() => setConfirm("approve")}
              >
                Approve simulation
              </button>
            </>
          )}
        </div>
      )}
      {dirty && (
        <p className="fine">
          Save edits before making a final decision. Revert affects only your
          unsaved text.
        </p>
      )}
      {confirm && (
        <Dialog
          title={
            confirm === "approve"
              ? "Approve this simulation?"
              : "Reject this simulation?"
          }
          onClose={() => {
            if (!busy) setConfirm(null);
          }}
        >
          <p>
            This records a final simulated decision for the selected evidence.
            It cannot be edited or undone. No external action will occur.
          </p>
          <blockquote>{action?.text}</blockquote>
          {error && <Alert>{error}</Alert>}
          <div className="actions">
            <button disabled={busy} onClick={() => setConfirm(null)}>
              Keep reviewing
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() => submit(confirm)}
            >
              {busy
                ? "Committing decision…"
                : `Confirm ${confirm === "approve" ? "approval" : "rejection"}`}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
function preference(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Session preference remains active. */
  }
}

export default function App() {
  const [collapsed, setCollapsed] = useState(
    () => preference("sentinel-sidebar", "") === "closed",
  );
  const [theme, setTheme] = useState(() =>
    preference(
      "sentinel-theme",
      window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark",
    ) === "light"
      ? "light"
      : "dark",
  );
  const [publishedContext, setPublishedContext] = useState<PublishedContext>();
  const [mapContext, setMapContext] = useState<MapContext>();
  const [activeMap, setActiveMap] = useState("");
  const [previewId, setPreviewId] = useState<string>();
  const [mapCommand, setMapCommand] = useState<WorkspaceAction>();
  const clearMapCommand = useCallback((handled: WorkspaceAction) => {
    setMapCommand((current) => (current === handled ? undefined : current));
  }, []);
  const [assistantNote, setAssistantNote] = useState<{
    id: string;
    text: string;
  }>();
  const [chatTarget, setChatTarget] = useState<string | null>();
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [catalogError, setCatalogError] = useState(""),
    [kind, setKind] = useState<Kind>("supplier_delay"),
    [forms, setForms] = useState(defaults),
    [view, setView] = useState<"workspace" | "map" | "history" | "published">(
      "workspace",
    ),
    [result, setResult] = useState<Analysis | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [evidence, setEvidence] = useState<string | null>(null),
    [history, setHistory] = useState<History | null>(null),
    [historyError, setHistoryError] = useState(""),
    [historyLoading, setHistoryLoading] = useState(false),
    [existing, setExisting] = useState<Action | undefined>(),
    [reviewSelection, setReviewSelection] = useState(""),
    [replay, setReplay] = useState(false);
  const [studyMode, setStudyMode] = useState<StudyMode>("normal");
  const sequence = useRef(0),
    controller = useRef<AbortController | null>(null),
    resultHeading = useRef<HTMLHeadingElement>(null);
  const task = tasks.find((t) => t.kind === kind)!,
    form = forms[kind];
  function loadCatalog() {
    setCatalogError("");
    api<Catalog>("/catalog")
      .then(setCatalog)
      .catch((e) => setCatalogError(e.message));
  }
  function loadHistory() {
    setHistoryLoading(true);
    setHistoryError("");
    api<History>("/history")
      .then(setHistory)
      .catch((e) => setHistoryError(e.message))
      .finally(() => setHistoryLoading(false));
  }
  useEffect(() => {
    loadCatalog();
    return () => controller.current?.abort();
  }, []);
  function reset() {
    sequence.current++;
    controller.current?.abort();
    setLoading(false);
    setResult(null);
    setError("");
    setExisting(undefined);
    setReviewSelection("");
    setReplay(false);
    setChatTarget(undefined);
    setEvidence(null);
  }
  function choose(next: Kind) {
    reset();
    const previous = readSession<Record<string, Analysis>>(
      "workspace-results",
      {},
    )[next];
    if (previous) {
      setResult(previous);
      setForms((f) => ({ ...f, [next]: previous.task ?? f[next] }));
    }

    setKind(next);
    setView("workspace");
  }
  function update(values: Partial<Task>) {
    reset();
    const previous = readSession<Record<string, Analysis>>(
      "workspace-results",
      {},
    );
    delete previous[kind];
    writeSession("workspace-results", previous);
    setForms({ ...forms, [kind]: { ...form, ...values } });
  }
  async function run(e: React.FormEvent) {
    e.preventDefault();
    const id = ++sequence.current;
    controller.current?.abort();
    controller.current = new AbortController();
    setLoading(true);
    setError("");
    setResult(null);
    setExisting(undefined);
    setReviewSelection("");
    setReplay(false);
    try {
      const next = await runStudyAnalysis(
        form,
        studyMode,
        catalog?.reference_date ?? "2026-09-30",
        catalog?.dataset_fingerprint ?? "unavailable",
        controller.current.signal,
      );
      if (id === sequence.current) {
        setResult(next);
        if (studyMode === "normal" || studyMode === "slow")
          writeSession("workspace-results", {
            ...readSession<Record<string, Analysis>>("workspace-results", {}),
            [kind]: next,
          });
        setStudyMode("normal");
        setTimeout(() => resultHeading.current?.focus(), 0);
      }
    } catch (e) {
      if (id === sequence.current && (e as Error).name !== "AbortError")
        setError((e as Error).message);
      if (id === sequence.current) setStudyMode("normal");
    } finally {
      if (id === sequence.current) setLoading(false);
    }
  }
  async function openSnapshot(
    id: string,
    action?: Action,
    citation?: ChatCitation,
  ) {
    reset();
    setView("workspace");
    setLoading(true);
    const serial = sequence.current;
    try {
      const next = await api<Analysis>("/analyses/" + id);
      if (serial !== sequence.current) return;
      if (
        action &&
        (action.analysis_id !== next.analysis_id ||
          action.evidence_id !== next.evidence_id)
      )
        throw new Error(
          "Saved review evidence does not match its verified analysis snapshot.",
        );
      if (
        citation &&
        (citation.scope.version !== next.dataset_fingerprint ||
          citation.scope.evidence_id !== next.evidence_id ||
          (citation.scope.target_id &&
            !next.targets?.some(
              (target) => target.id === citation.scope.target_id,
            )))
      ) {
        throw new Error(
          "The chat source no longer matches the saved analysis.",
        );
      }
      setResult(next);
      setExisting(action);
      setReplay(true);
      if (next.task) {
        setKind(next.task.kind);
        setForms((f) => ({ ...f, [next.task!.kind]: next.task! }));
      }
      if (citation?.scope.evidence_id) {
        setChatTarget(citation.scope.target_id ?? undefined);
        setEvidence(citation.scope.evidence_id);
      } else setTimeout(() => resultHeading.current?.focus(), 0);
    } catch (e) {
      if (serial === sequence.current) setError((e as Error).message);
    } finally {
      if (serial === sequence.current) setLoading(false);
    }
  }
  async function applyAssistantAction(action: WorkspaceAction) {
    if (
      action.kind === "theme" &&
      (action.identity === "light" || action.identity === "dark")
    ) {
      setTheme(action.identity);
      savePreference("sentinel-theme", action.identity);
      return;
    }
    if (action.kind === "open_review" || action.kind === "draft_review") {
      if (!action.identity || !/^[a-zA-Z0-9-]{1,100}$/.test(action.identity))
        return;
      const serial = sequence.current;
      try {
        const record = await api<Action>("/proposals/" + action.identity);
        if (serial !== sequence.current) return;
        const version =
          action.kind === "draft_review"
            ? `${record.evidence_id}:${record.revision}`
            : record.evidence_id;
        if (version !== action.version)
          throw new Error(
            "This review changed. Ask the assistant to check its latest revision.",
          );
        await openSnapshot(record.analysis_id, record);
        setAssistantNote(
          action.kind === "draft_review" && action.text
            ? { id: record.id, text: action.text }
            : undefined,
        );
      } catch (failure) {
        if (serial === sequence.current) setError((failure as Error).message);
      }
      return;
    }
    if (
      action.kind === "inspect_map" &&
      (!action.record ||
        ![
          "supplier",
          "warehouse",
          "shipment",
          "order",
          "order_item",
          "product",
          "store",
          "facility",
          "customer",
          "relationship",
        ].includes(action.record.kind) ||
        (action.record.map_id && !/^[a-f0-9]{24}$/.test(action.record.map_id)))
    )
      return;
    if (
      action.kind === "select_map" &&
      !/^[a-f0-9]{24}$/.test(action.identity ?? "")
    )
      return;
    if (
      [
        "inspect_map",
        "open_import",
        "select_map",
        "fit_map",
        "reset_map",
      ].includes(action.kind)
    ) {
      setMapContext(undefined);
      setMapCommand({ ...action });
      setView("map");
    }
  }
  function select(
    name: "supplier_id" | "warehouse_id" | "product_id",
    title: string,
    optional = false,
  ) {
    return (
      <label>
        {title}
        <select
          value={String(form[name] ?? "")}
          onChange={(e) => update({ [name]: e.target.value || undefined })}
          required={!optional}
        >
          {optional && <option value="">All suppliers</option>}
          {Object.entries(catalog?.entities[name] ?? {}).map(
            ([id, aliases]) => (
              <option key={id} value={id}>
                {aliases.find(
                  (a) =>
                    a.startsWith("Supplier ") ||
                    a.startsWith("Warehouse ") ||
                    a.startsWith("Product "),
                ) ?? id}{" "}
                · {id}
              </option>
            ),
          )}
        </select>
      </label>
    );
  }
  const status = loading
    ? "loading"
    : error
      ? "error"
      : (result?.state ?? "initial");
  const recommendationId = existing?.recommendation_id ?? reviewSelection;
  const reviewTargetId = result?.recommendations.find(
    (r) => r.id === recommendationId,
  )?.target_id;
  const unresolvedReviewTarget =
    !!recommendationId &&
    (!reviewTargetId ||
      !result?.targets?.some((target) => target.id === reviewTargetId));
  const columns: Record<Kind, string[]> = {
    supplier_delay: [
      "supplier_id",
      "supplier_name",
      "evaluable_shipments",
      "excluded_shipments",
      "late_delivery_rate",
    ],
    stockout: [
      "product_id",
      "warehouse_id",
      "inventory_date",
      "on_hand",
      "avg_daily_demand",
      "history_days",
      "days_of_cover",
      "review_level",
    ],
    forecast: ["demand_date", "units"],
    supplier_risk: [
      "supplier_id",
      "late_delivery_rate",
      "evaluable_shipments",
      "missing_or_invalid_shipments",
      "recent_delay_events",
      "review_level",
      "review_reasons",
    ],
    what_if: [
      "product_id",
      "inventory_date",
      "on_hand",
      "avg_daily_demand",
      "history_days",
      "scenario_daily_demand",
      "days_of_cover",
      "scenario_days_of_cover",
    ],
  };
  return (
    <div className={`app-shell ${collapsed ? "sidebar-collapsed" : ""}`}>
      <a href="#main" className="skip-link">
        Skip to workspace
      </a>
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Sentinel workspace home">
          <div className="brand-mark">
            <ShieldCheck />
          </div>
          <span>
            SENTINEL<small>Evidence before action</small>
          </span>
        </a>
        <button
          type="button"
          className="sidebar-toggle"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-controls="primary-navigation"
          aria-expanded={!collapsed}
          onClick={() => {
            setCollapsed(!collapsed);
            savePreference("sentinel-sidebar", collapsed ? "open" : "closed");
          }}
        >
          <PanelLeft size={18} aria-hidden="true" />
          <span>{collapsed ? "Expand sidebar" : "Collapse sidebar"}</span>
        </button>
        <nav aria-label="Primary" id="primary-navigation">
          <button
            className={`nav-task ${view === "workspace" ? "active" : ""}`}
            aria-label="Analyze"
            aria-current={view === "workspace" ? "page" : undefined}
            onClick={() => choose(kind)}
          >
            <SlidersHorizontal size={19} />
            <span>Analyze</span>
          </button>
          <button
            className={`nav-task ${view === "map" ? "active" : ""}`}
            aria-label="Supply Chain Map"
            aria-current={view === "map" ? "page" : undefined}
            onClick={() => {
              if (view !== "map") {
                setMapContext(undefined);
                setMapCommand(undefined);
                setPreviewId(undefined);
              }
              setView("map");
            }}
          >
            <Layers size={19} />
            <span>Supply Chain Map</span>
          </button>
          <button
            className={`nav-task ${view === "history" ? "active" : ""}`}
            aria-label="History"
            aria-current={view === "history" ? "page" : undefined}
            onClick={() => {
              reset();
              setView("history");
              loadHistory();
            }}
          >
            <HistoryIcon size={19} />
            <span>History</span>
          </button>
          {catalog && !catalog.public_demo && (
            <button
              className={`nav-task ${view === "published" ? "active" : ""}`}
              aria-label="Published data"
              aria-current={view === "published" ? "page" : undefined}
              onClick={() => {
                if (view !== "published") setPublishedContext(undefined);
                setView("published");
              }}
            >
              <LineChart size={19} aria-hidden="true" />
              <span>Published data</span>
            </button>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="local-badge">
            <span className={catalog ? "online-dot" : "offline-dot"} />
            {catalog
              ? catalog.public_demo
                ? "Public demo connected"
                : "Local workspace connected"
              : "Connecting to Sentinel"}
          </div>
          <p>
            {catalog?.public_demo
              ? "Temporary workspace · Synthetic data"
              : "Single-user · Synthetic data"}
            <br />
            {catalog?.public_demo
              ? "Published datasets are local only"
              : "Human-reviewed simulations"}
          </p>
          <small>SIGSEGV / CMPS 4200</small>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span>
            <Layers size={16} /> Operations /{" "}
            {view === "history"
              ? "History"
              : view === "published"
                ? "Published data"
                : view === "map"
                  ? "Map"
                  : "Analyze"}
          </span>
          <div>
            <button
              type="button"
              aria-label="Light theme"
              aria-pressed={theme === "light"}
              onClick={() => {
                const next = theme === "light" ? "dark" : "light";
                setTheme(next);
                savePreference("sentinel-theme", next);
              }}
            >
              <SunMoon size={16} aria-hidden="true" />{" "}
              {theme === "light" ? "Light" : "Dark"}
            </button>
            <span className="synthetic-badge">
              {view === "published" ? "HISTORICAL SOURCES" : "SYNTHETIC DATA"}
            </span>
            <span className="reference">
              Reference date{" "}
              <strong>{catalog?.reference_date ?? "Loading…"}</strong>
            </span>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {catalogError && (
            <Alert>
              {catalogError} <button onClick={loadCatalog}>Reconnect</button>
            </Alert>
          )}
          {view === "published" ? (
            <PublishedData onContext={setPublishedContext} />
          ) : view === "map" ? (
            <MapWorkspace
              onSource={setMapContext}
              onMapChange={setActiveMap}
              onPreview={setPreviewId}
              command={mapCommand}
              onCommandHandled={clearMapCommand}
              datasetFingerprint={catalog?.dataset_fingerprint ?? "loading"}
            />
          ) : view === "history" ? (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">REVIEW & ACCOUNTABILITY</div>
                  <h1>Decision history</h1>
                  <p>
                    Verified snapshots of what was reviewed, edited and decided.
                  </p>
                </div>
                <button onClick={loadHistory} disabled={historyLoading}>
                  <RefreshCw size={16} /> Refresh history
                </button>
              </div>
              {historyError && <Alert>{historyError}</Alert>}
              {historyLoading ? (
                <div className="panel empty-panel" role="status">
                  Verifying the audit chain…
                </div>
              ) : (
                history && (
                  <>
                    <div className="history-summary panel">
                      <ShieldCheck />
                      <div>
                        <strong>
                          {history.event_count} audit events verified
                        </strong>
                        <p>
                          Snapshot replay does not re-execute queries or
                          actions. Local hashes do not authenticate reviewers.
                        </p>
                      </div>
                    </div>
                    <section className="panel">
                      <h2>Saved proposals</h2>
                      {!history.actions.length ? (
                        <p className="muted">
                          No proposals yet. Complete an analysis and save a
                          selected recommendation to begin.
                        </p>
                      ) : (
                        history.actions.map((a) => {
                          const summary = history.summaries[a.analysis_id];
                          const target =
                            summary?.recommendations[a.recommendation_id]
                              ?.target_label ?? "Target unavailable";
                          const state = a.state.replaceAll("_", " ");
                          return (
                            <article className="history-item" key={a.id}>
                              <div>
                                <span
                                  className={`tag ${a.state === "pending" ? "amber-tag" : ""}`}
                                >
                                  {state}
                                </span>
                                <h3>{target} follow-up</h3>
                                <p>
                                  {summary?.task_label ?? "Saved analysis"} ·{" "}
                                  {summary?.scope_label ?? "Scope unavailable"}{" "}
                                  ·{" "}
                                  {summary?.period_label ??
                                    "Period unavailable"}
                                </p>
                                <p>{a.text}</p>
                                <p>
                                  {a.reviewer} · revision {a.revision} ·
                                  simulated decision
                                </p>
                              </div>
                              <button
                                aria-label={`Open review · ${target} · ${summary?.task_label ?? "Saved analysis"} · ${summary?.period_label ?? "period unavailable"} · ${state}`}
                                onClick={() => openSnapshot(a.analysis_id, a)}
                              >
                                Open review <ArrowRight size={16} />
                              </button>
                            </article>
                          );
                        })
                      )}
                    </section>
                    <section className="panel">
                      <h2>Analysis snapshots</h2>
                      {history.events
                        .filter((e) => e.event_type === "analysis_saved")
                        .reverse()
                        .map((e) => {
                          const analysisId = String(e.payload.analysis_id);
                          const summary = history.summaries[analysisId];
                          const description = summary
                            ? `${summary.task_label} · ${summary.scope_label} · ${summary.period_label} · Reference ${analysisId.slice(0, 8)}`
                            : `Saved analysis ${analysisId.slice(0, 8)} · details unavailable`;
                          return (
                            <div className="event-row" key={e.event_id}>
                              <span>
                                <FileSearch size={17} />
                                <span className="event-description">
                                  <strong>{description}</strong>
                                  <small>
                                    {new Date(e.timestamp).toLocaleString()}
                                  </small>
                                </span>
                              </span>
                              <button
                                aria-label={`Replay snapshot · ${description}`}
                                onClick={() => openSnapshot(analysisId)}
                              >
                                Replay snapshot
                              </button>
                            </div>
                          );
                        })}
                      {history.events
                        .filter((e) => e.event_type === "legacy_imported")
                        .map((e) => (
                          <details key={e.event_id}>
                            <summary>
                              Preserved legacy audit ·{" "}
                              {String(e.payload.event_count)} events
                            </summary>
                            <Legacy identity={String(e.payload.snapshot_id)} />
                          </details>
                        ))}
                    </section>
                    <details className="panel">
                      <summary>Verified audit details</summary>
                      <p className="hash">Chain head: {history.head_hash}</p>
                      {history.events.map((e) => (
                        <details key={e.event_id}>
                          <summary>
                            {e.event_type} · {e.actor} ·{" "}
                            {new Date(e.timestamp).toLocaleString()}
                          </summary>
                          <pre>{JSON.stringify(e, null, 2)}</pre>
                        </details>
                      ))}
                    </details>
                  </>
                )
              )}
            </>
          ) : (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">
                    {String(tasks.indexOf(task) + 1).padStart(2, "0")} /
                    SUPPLY-CHAIN ANALYSIS
                  </div>
                  <h1>{task.title}</h1>
                  <p>{task.description}</p>
                </div>
                <div className="heading-icon">
                  <task.icon size={30} />
                </div>
              </div>
              <div className="analysis-grid">
                <section className="panel task-panel">
                  <div className="section-title">
                    <SlidersHorizontal size={18} />
                    <h2>Define the analysis</h2>
                  </div>
                  <form onSubmit={run}>
                    <label htmlFor="analysis-task">
                      Analysis task
                      <select
                        id="analysis-task"
                        value={kind}
                        onChange={(event) => choose(event.target.value as Kind)}
                      >
                        {tasks.map((item) => (
                          <option key={item.kind} value={item.kind}>
                            {item.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <fieldset disabled={!catalog || loading}>
                      <legend className="sr-only">{task.title} inputs</legend>
                      {kind === "supplier_delay" && (
                        <>
                          {select("supplier_id", "Supplier", true)}
                          <div className="field-pair">
                            <label>
                              From date
                              <input
                                type="date"
                                required
                                max={catalog?.reference_date}
                                value={form.start_date ?? ""}
                                onChange={(e) =>
                                  update({ start_date: e.target.value })
                                }
                              />
                            </label>
                            <label>
                              Through date
                              <input
                                type="date"
                                required
                                min={form.start_date}
                                max={catalog?.reference_date}
                                value={form.end_date ?? ""}
                                onChange={(e) =>
                                  update({ end_date: e.target.value })
                                }
                              />
                            </label>
                          </div>
                          <p className="fine">
                            Both dates are included. Rates use promised delivery
                            dates and evaluable observations.
                          </p>
                        </>
                      )}
                      {kind === "stockout" && (
                        <>
                          <label>
                            Coverage threshold (days)
                            <input
                              type="number"
                              min="1"
                              max="90"
                              step="1"
                              required
                              value={form.horizon_days ?? ""}
                              onChange={(e) =>
                                update({
                                  horizon_days: e.target.value
                                    ? Number(e.target.value)
                                    : undefined,
                                })
                              }
                            />
                          </label>
                          <p className="fine">
                            All products and warehouses. Coverage below this
                            threshold triggers review; it is not a guaranteed
                            stockout.
                          </p>
                        </>
                      )}
                      {kind === "forecast" && (
                        <>
                          {select("product_id", "Product")}
                          {select("warehouse_id", "Warehouse")}
                          <div className="fixed-value">
                            <span>Forecast horizon</span>
                            <strong>14 days</strong>
                          </div>
                        </>
                      )}
                      {kind === "supplier_risk" &&
                        select("supplier_id", "Supplier")}
                      {kind === "what_if" && (
                        <>
                          {select("warehouse_id", "Warehouse")}
                          <label>
                            Demand increase (%)
                            <input
                              type="number"
                              min="0"
                              max="200"
                              step="0.1"
                              required
                              value={form.increase_percent ?? ""}
                              onChange={(e) =>
                                update({
                                  increase_percent: e.target.value
                                    ? Number(e.target.value)
                                    : undefined,
                                })
                              }
                            />
                          </label>
                          <p className="fine">
                            An increase <strong>by</strong> this percentage, not
                            an increase to it. All products at the selected
                            warehouse.
                          </p>
                        </>
                      )}
                      <details className="interpretation">
                        <summary>Request interpretation</summary>
                        <span>INTERPRETATION PREVIEW</span>
                        <p>{interpretation(form)}</p>
                      </details>
                      <button className="primary run-button" type="submit">
                        {loading ? (
                          "Analyzing verified data…"
                        ) : (
                          <>
                            Run analysis <ArrowRight size={17} />
                          </>
                        )}
                      </button>
                      <details className="study-controls">
                        <summary>Study response controls</summary>
                        <label>
                          Next response (one use)
                          <select
                            value={studyMode}
                            onChange={(event) =>
                              setStudyMode(event.target.value as StudyMode)
                            }
                          >
                            <option value="normal">
                              Verified synthetic result
                            </option>
                            <option value="slow">Slow verified result</option>
                            <option value="uncertain">
                              Simulated uncertainty
                            </option>
                            <option value="error">
                              Recoverable simulated error
                            </option>
                          </select>
                        </label>
                        <p className="fine">
                          Simulation states are labeled and cannot create a
                          review or change stored evidence. The next run returns
                          to the verified result.
                        </p>
                      </details>
                    </fieldset>
                  </form>
                </section>
                <section
                  className={`panel result-panel state-${status}`}
                  aria-busy={loading}
                >
                  <div className="section-title result-title">
                    <h2 ref={resultHeading} tabIndex={-1}>
                      {result ? "Answer" : "Result"}
                    </h2>
                  </div>
                  <div
                    role="status"
                    aria-live="polite"
                    className={
                      status === "initial" ? "sr-only" : "status-message"
                    }
                  >
                    {loading
                      ? "Checking the request, running read-only analysis and saving evidence…"
                      : error
                        ? "Analysis unavailable. Your task inputs are preserved."
                        : (result?.message ?? "Ready to analyze.")}
                  </div>
                  {loading ? (
                    <div className="loading-state">
                      <div className="spinner" />
                      <h3>Working with the source evidence</h3>
                      <p>
                        Validating your task, computing results and preserving
                        the snapshot.
                      </p>
                    </div>
                  ) : error ? (
                    <>
                      <Alert>{error}</Alert>
                      <p className="muted">
                        Review the inputs or service status, then use Run
                        analysis to retry.
                      </p>
                    </>
                  ) : !result ? (
                    <div className="empty-panel">
                      <p>
                        Choose a task, set its inputs, and run the analysis. The
                        answer and its evidence will appear here.
                      </p>
                    </div>
                  ) : (
                    <>
                      {replay && (
                        <p className="snapshot-note">
                          Saved snapshot · {result.reference_date} dataset
                          reference. Replaying does not run the analysis again.
                        </p>
                      )}
                      {result.state !== "success" && (
                        <div className="recovery">
                          <h3>
                            {result.state === "empty"
                              ? "No matching observations"
                              : result.state === "uncertain"
                                ? "Review the available information"
                                : "Analysis could not complete"}
                          </h3>
                          <p>
                            {result.state === "empty"
                              ? "The query completed without matching rows. Adjust the threshold or date range; no recommendation was invented."
                              : "No operational recommendation was inferred. Inspect available evidence, correct the data or fields, then run again."}
                          </p>
                        </div>
                      )}
                      {result.state === "success" && (
                        <>
                          <div className="result-lead">
                            <strong>{resultLead(result, kind).title}</strong>
                            <p>{resultLead(result, kind).detail}</p>
                          </div>
                          {result.forecast ? (
                            <>
                              <ForecastChart forecast={result.forecast} />
                              <p className="fine">
                                {result.forecast.history_days} daily historical
                                observations · point estimates only.
                              </p>
                            </>
                          ) : (
                            <>
                              {kind === "stockout" && (
                                <p className="fine">
                                  Coverage is stock units on the inventory date
                                  divided by the mean units per day from{" "}
                                  {result.rows[0]?.history_days} observed daily
                                  demand values through {result.reference_date}.
                                  Missing or excluded observations appear in
                                  population quality. Coverage is an estimate,
                                  not a guaranteed stockout date.
                                </p>
                              )}
                              {kind === "what_if" && (
                                <p className="fine">
                                  The scenario scales the same{" "}
                                  {result.rows[0]?.history_days} observed daily
                                  demand values through {result.reference_date}
                                  by {form.increase_percent}%, while stock stays
                                  fixed. Replenishment, allocations, lead times
                                  and capacity are not modeled.
                                </p>
                              )}
                              {kind === "what_if" && (
                                <ScenarioChart rows={result.rows} />
                              )}
                              <Table
                                rows={result.rows}
                                columns={columns[kind]}
                                caption={task.title + " results"}
                              />
                            </>
                          )}
                        </>
                      )}
                      {result.quality && (
                        <details
                          aria-label="Population quality"
                          className="limitations"
                        >
                          <summary>
                            Quality and exclusions ·{" "}
                            {result.quality.entities.unevaluable} unevaluable
                          </summary>
                          <p>
                            {result.quality.entities.assessed} assessed ·{" "}
                            {result.quality.entities.matching} matching ·{" "}
                            {result.quality.entities.not_matching} assessed
                            outside threshold ·{" "}
                            {result.quality.entities.unevaluable} unevaluable ·{" "}
                            {result.quality.entities.total} total observed
                            entities
                          </p>
                          <p>
                            {result.quality.missing_observations} missing
                            expected daily observations
                          </p>
                          <p>{result.quality.scope}</p>
                          <Table
                            caption="Observation quality counts"
                            rows={Object.entries(
                              result.quality.observations,
                            ).map(([kind, counts]) => ({ kind, ...counts }))}
                          />
                          {result.targets
                            ?.filter((t) => !t.assessed)
                            .map((t) => (
                              <p key={t.id}>
                                {t.label}: {t.reasons.join("; ")} ·{" "}
                                {t.missing_observations} missing observations
                              </p>
                            ))}
                        </details>
                      )}
                      {result.forecast_context && (
                        <details aria-label="Forecast dates">
                          <summary>Forecast origin and freshness</summary>
                          <p>
                            Reference: {result.forecast_context.reference_date}{" "}
                            · last observed:{" "}
                            {result.forecast_context.last_observed_date ??
                              "unavailable"}{" "}
                            · origin:{" "}
                            {result.forecast_context.forecast_origin ??
                              "unavailable"}
                          </p>
                          <p>
                            Prediction dates:{" "}
                            {result.forecast_context.prediction_start ??
                              "unavailable"}{" "}
                            through{" "}
                            {result.forecast_context.prediction_end ??
                              "unavailable"}{" "}
                            ·{" "}
                            {result.forecast_context.freshness_status.replaceAll(
                              "_",
                              " ",
                            )}
                          </p>
                        </details>
                      )}
                      {result.evidence_id && (
                        <button
                          className="evidence-button"
                          aria-label="View evidence — Inspect source evidence"
                          onClick={() => setEvidence(result.evidence_id)}
                        >
                          <FileSearch size={18} /> View evidence{" "}
                          <ArrowRight size={16} />
                        </button>
                      )}
                      <details className="limitations">
                        <summary>Context, assumptions and limitations</summary>
                        <ul>
                          {result.warnings.map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      </details>
                      {result.recommendations.length > 0 && (
                        <Review
                          key={result.analysis_id + (existing?.id ?? "")}
                          analysis={result}
                          existing={existing}
                          onSaved={() => {}}
                          onSelectionChange={setReviewSelection}
                          proposedNote={
                            assistantNote && existing?.id === assistantNote.id
                              ? assistantNote.text
                              : undefined
                          }
                        />
                      )}
                    </>
                  )}
                </section>
              </div>
            </>
          )}
          <footer className="footer">
            <span>Sentinel / SIGSEGV</span>
            <span>
              {view === "published"
                ? "Historical datasets · Independent sources"
                : "Synthetic observations · Human-reviewed simulations"}
            </span>
          </footer>
        </main>
      </div>
      <Chat
        workspace={view}
        activeMap={view === "map" ? activeMap : undefined}
        previewId={view === "map" ? previewId : undefined}
        onAction={(action) => void applyAssistantAction(action)}
        contextLabel={
          view === "workspace" && result
            ? task.title
            : view === "published"
              ? publishedContext
                ? `Published data · ${publishedContext.kind}`
                : "Published data"
              : view === "map"
                ? mapContext
                  ? mapContext.map_id
                    ? "Imported map record"
                    : `Map · ${mapContext.kind} ${mapContext.record_id}`
                  : "Map · no record selected"
                : "Workspace help"
        }
        targetId={view === "workspace" ? reviewTargetId : undefined}
        analysisId={
          view === "workspace" && result?.evidence_id
            ? result.analysis_id
            : undefined
        }
        published={view === "published" ? publishedContext : undefined}
        mapRecord={view === "map" ? mapContext : undefined}
        onEvidence={(citation) => {
          if (citation.scope.analysis_id)
            void openSnapshot(citation.scope.analysis_id, undefined, citation);
        }}
      />
      {evidence && (
        <EvidenceDialog
          id={evidence}
          targets={result?.targets ?? []}
          reviewTargetId={chatTarget ?? reviewTargetId}
          unresolvedReviewTarget={chatTarget ? false : unresolvedReviewTarget}
          onClose={() => {
            setChatTarget(undefined);
            setEvidence(null);
          }}
        />
      )}
    </div>
  );
}
function Legacy({ identity }: { identity: string }) {
  const [events, setEvents] = useState<unknown>(null),
    [error, setError] = useState("");
  useEffect(() => {
    api("/legacy/" + identity)
      .then(setEvents)
      .catch((e) => setError(e.message));
  }, [identity]);
  return error ? (
    <Alert>{error}</Alert>
  ) : (
    <pre>
      {events
        ? JSON.stringify(events, null, 2)
        : "Loading original verified events…"}
    </pre>
  );
}
