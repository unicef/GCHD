// Small ranked bar charts (plain HTML, no chart library): the top units of one table column.
import { escapeHtml } from "./ui";

export interface TopBarsSpec {
  title: string;                       // e.g. "Children exposed"
  key: string;                         // column to rank by
  fmt: (v: number) => string;
  name: (r: Record<string, unknown>) => string;
  sub?: (r: Record<string, unknown>) => string;     // second line in the tooltip (e.g. the province)
  extra?: (r: Record<string, unknown>) => string;   // more tooltip lines
  onClick?: (r: Record<string, unknown>) => void;
  clickHint?: string;                                // tooltip line when clickable
  n?: number;
  caption?: boolean;                                 // false: the heading above already names the chart
}

let tip: HTMLDivElement | null = null;
function tooltip(): HTMLDivElement {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "bar-tip";
    tip.hidden = true;
    document.body.append(tip);
  }
  return tip;
}

/** The top `n` rows by `key` (rows with no value are left out), as horizontal bars from a zero baseline. */
export function topBars(rows: Record<string, unknown>[], s: TopBarsSpec): HTMLElement {
  const n = s.n ?? 10;
  const valid = rows.filter((r) => typeof r[s.key] === "number" && Number.isFinite(r[s.key] as number));
  const top = [...valid].sort((a, b) => (b[s.key] as number) - (a[s.key] as number)).slice(0, n);
  const fig = document.createElement("figure");
  fig.className = "topbars";
  fig.innerHTML = s.caption === false ? "" : `<figcaption>${escapeHtml(s.title)}</figcaption>`;
  if (!top.length) {
    fig.insertAdjacentHTML("beforeend", `<p class="note">No units with data.</p>`);
    return fig;
  }
  const max = Math.max(...top.map((r) => r[s.key] as number));
  const min = Math.min(...valid.map((r) => r[s.key] as number));
  if (max === min) {
    fig.insertAdjacentHTML("beforeend", `<p class="note">All ${valid.length} units have the same value: ${escapeHtml(s.fmt(max))}.</p>`);
    return fig;
  }
  const atMax = valid.filter((r) => r[s.key] === max).length;
  if (atMax >= n) {
    fig.insertAdjacentHTML("beforeend", `<p class="note">${atMax.toLocaleString()} of ${valid.length.toLocaleString()} units share the highest value, ${escapeHtml(s.fmt(max))}, so there is no top ${n}.</p>`);
    return fig;
  }
  if (max <= 0) {
    fig.insertAdjacentHTML("beforeend", `<p class="note">No unit is above ${escapeHtml(s.fmt(max))}.</p>`);
    return fig;
  }
  const list = document.createElement("ol");
  for (const r of top) {
    const v = r[s.key] as number;
    const li = document.createElement("li");
    const label = `${s.name(r)}: ${s.fmt(v)}`;
    li.innerHTML = `<span class="lab" title="${escapeHtml(s.name(r))}">${escapeHtml(s.name(r))}</span>`
      + `<span class="track"><span class="bar" style="width:calc((100% - 64px) * ${Math.max(0, v / max).toFixed(4)})"></span>`
      + `<span class="val">${escapeHtml(s.fmt(v))}</span></span>`;
    li.tabIndex = 0;
    li.setAttribute("aria-label", label);
    const t = tooltip();
    const show = (x: number, y: number) => {
      t.innerHTML = `<b>${escapeHtml(s.name(r))}</b>${s.sub ? `<br><small>${escapeHtml(s.sub(r))}</small>` : ""}`
        + `<br>${escapeHtml(s.title)}: <b>${escapeHtml(s.fmt(v))}</b>${s.extra ? `<br>${s.extra(r)}` : ""}`
        + (s.onClick ? `<br><small>${escapeHtml(s.clickHint ?? "Click for all hazards")}</small>` : "");
      t.hidden = false;
      const w = t.offsetWidth;
      t.style.left = `${Math.min(x + 12, document.documentElement.clientWidth - w - 8)}px`;
      t.style.top = `${y + 14}px`;
    };
    li.addEventListener("mousemove", (e) => show(e.clientX, e.clientY));
    li.addEventListener("focus", () => { const b = li.getBoundingClientRect(); show(b.left + 40, b.bottom - 10); });
    for (const ev of ["mouseleave", "blur"]) li.addEventListener(ev, () => (t.hidden = true));
    if (s.onClick) {
      li.classList.add("clickable");
      li.addEventListener("click", () => { t.hidden = true; s.onClick!(r); });
      li.addEventListener("keydown", (e) => { if (e.key === "Enter") { t.hidden = true; s.onClick!(r); } });
    }
    list.append(li);
  }
  fig.append(list);
  if (valid.length > n) fig.insertAdjacentHTML("beforeend", `<p class="note">Top ${n} of ${valid.length} units with data.</p>`);
  if (rows.length > valid.length && valid.length <= n) fig.insertAdjacentHTML("beforeend", `<p class="note">Not shown: ${rows.length - valid.length} with no data.</p>`);
  return fig;
}
