// Small DOM helpers shared by the AI tool and the Basic tool.
import { downloadCsv } from "./csv";
import type { Table } from "./duck";

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

export const fmtCell = (v: unknown) => typeof v === "number"
  ? (Number.isInteger(v) ? v.toLocaleString() : Number(v.toPrecision(4)).toLocaleString())
  : escapeHtml(String(v ?? ""));

export interface MenuItem { label: string; title?: string; run: () => unknown }

/** A small menu under `anchor`; closes on a choice, a click elsewhere or Escape. */
export function dropMenu(anchor: HTMLElement, items: MenuItem[]) {
  document.querySelector(".dropmenu")?.remove();
  const m = document.createElement("div");
  m.className = "dropmenu";
  m.setAttribute("role", "menu");
  const r = anchor.getBoundingClientRect();
  m.style.top = `${r.bottom + 2}px`;
  m.style.right = `${Math.max(4, document.documentElement.clientWidth - r.right)}px`;
  const close = () => { m.remove(); document.removeEventListener("mousedown", outside, true); document.removeEventListener("keydown", esc, true); };
  const outside = (e: Event) => { if (!m.contains(e.target as Node)) close(); };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  for (const it of items) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.textContent = it.label;
    if (it.title) b.title = it.title;
    b.onclick = () => { close(); void it.run(); };
    m.append(b);
  }
  document.body.append(m);
  setTimeout(() => { document.addEventListener("mousedown", outside, true); document.addEventListener("keydown", esc, true); });
  m.querySelector("button")?.focus();
}

/** A result block: title, notes, a table of the first `limit` rows and a CSV button with all rows.
 *  With `csvMore`, the button opens a menu: this table, then the extra downloads. */
export function resultBlock(t: Table, title: string, csvName: string, notes: string[] = [], limit = 200,
                            labels: Record<string, string> = {}, csvMore: MenuItem[] = [],
                            csvThisLabel = "This table"): HTMLDivElement {
  const d = document.createElement("div");
  d.className = "result";
  const shown = t.rows.slice(0, limit);
  d.innerHTML = `<h3><span>${escapeHtml(title)} <small>(${t.rows.length} rows)</small></span><button class="secondary" ${csvMore.length ? 'aria-haspopup="menu"' : ""}>CSV${csvMore.length ? " ▾" : ""}</button></h3>
    ${notes.map((n) => `<p class="note">${escapeHtml(n)}</p>`).join("")}
    <div style="overflow:auto"><table><thead><tr>${t.columns.map((c) => `<th title="${escapeHtml(c)}">${escapeHtml(labels[c] ?? c)}</th>`).join("")}</tr></thead>
    <tbody>${shown.map((row) => `<tr>${t.columns.map((c) => `<td class="${typeof row[c] === "number" ? "num" : ""}">${fmtCell(row[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    ${t.rows.length > shown.length ? `<p class="note">First ${shown.length} rows shown; the CSV has all ${t.rows.length}.</p>` : ""}`;
  const btn = d.querySelector("button")!;
  const mine = () => downloadCsv(csvName, t.columns, t.rows);
  btn.onclick = csvMore.length ? () => dropMenu(btn, [{ label: csvThisLabel, title: `${t.rows.length} rows, as in the table`, run: mine }, ...csvMore]) : mine;
  return d;
}
