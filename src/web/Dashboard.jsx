import { useEffect, useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "@phosphor-icons/react";
import { ownerName } from "../data/cashierOwners.js";
import { PAYMENT_METHOD_LABELS } from "../data/paymentLogic.js";
import { formatQuantity } from "./checkoutModel.js";
import {
  axisTicks, businessToday, change, chartPoints, compactMoney, marginOf, percent, periodRange, periods, weekMap, wholeMoney,
} from "./dashboardModel.js";
import { getRealDashboard } from "./supabase.js";
import "./dashboard.css";

const measure = (milli, unit) => `${formatQuantity(milli)} ${unit === "kg" ? "kg" : "u."}`;

function Delta({ current, previous }) {
  const ratio = change(current, previous);
  if (ratio === null) return null;
  const Icon = ratio < 0 ? ArrowDown : ArrowUp;
  return <span className="dash-delta" data-down={ratio < 0 || undefined}>
    <Icon size={14} weight="bold" aria-hidden="true" />
    <span className="dash-sr">{ratio < 0 ? "Baja" : "Sube"} </span>{percent(ratio)}
  </span>;
}

// Line of the period over the one it is compared with. Labels are HTML so they never stretch.
function SalesChart({ points, comparison }) {
  const [active, setActive] = useState(null);
  const max = Math.max(...points.flatMap((point) => [point.current ?? 0, point.previous ?? 0]));
  const ticks = axisTicks(max);
  const top = ticks.at(-1) || 1;
  const x = (index) => points.length === 1 ? 50 : index / (points.length - 1) * 100;
  const y = (value) => 100 - value / top * 100;
  const line = (field) => points.flatMap((point, index) => point[field] === null ? [] : [`${x(index)},${y(point[field])}`]);
  const current = line("current");
  const every = Math.ceil(points.length / 8);
  const point = active === null ? null : points[active];

  function follow(event) {
    const box = event.currentTarget.getBoundingClientRect();
    const index = Math.round((event.clientX - box.left) / box.width * (points.length - 1));
    const last = points.findLastIndex((candidate) => candidate.current !== null);
    setActive(Math.max(0, Math.min(last, index)));
  }

  return <div className="dash-chart">
    <div className="dash-chart-body">
      <div className="dash-axis" aria-hidden="true">
        {ticks.map((tick) => <span key={tick} style={{ top: `${y(tick)}%` }}>{compactMoney(tick)}</span>)}
      </div>
      <div className="dash-plot" onPointerMove={follow} onPointerDown={follow} onPointerLeave={() => setActive(null)}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Ventas del período. Los valores están en «Ver datos».">
          {ticks.map((tick) => <line key={tick} className="dash-grid" x1="0" x2="100" y1={y(tick)} y2={y(tick)} />)}
          <polyline className="dash-previous" points={line("previous").join(" ")} />
          {current.length > 1 && <polygon className="dash-area" points={`0,100 ${current.join(" ")} ${x(current.length - 1)},100`} />}
          <polyline className="dash-current" points={current.join(" ")} />
          {point && <line className="dash-cross" x1={x(active)} x2={x(active)} y1="0" y2="100" />}
        </svg>
        {(point || current.length === 1) && <span className="dash-dot"
          style={{ left: `${x(active ?? 0)}%`, top: `${y((point ?? points[0]).current)}%` }} />}
        {point && <div className="dash-tip" data-side={x(active) > 50 ? "left" : "right"} style={{ left: `${x(active)}%` }}>
          <small>{point.title}</small>
          <strong>{wholeMoney(point.current)}</strong>
          <small>{point.sales} {point.sales === 1 ? "venta" : "ventas"}</small>
          <small>Antes{point.previousTitle && ` (${point.previousTitle})`}: {wholeMoney(point.previous)}</small>
        </div>}
      </div>
    </div>
    <div className="dash-labels" aria-hidden="true">
      {points.map((entry, index) => index % every === 0 && <span key={entry.title} style={{ left: `${x(index)}%` }}>{entry.label}</span>)}
    </div>
    <div className="dash-legend">
      <span><i className="dash-key" />Este período</span>
      <span><i className="dash-key" data-previous />{comparison[0].toUpperCase() + comparison.slice(1)}</span>
    </div>
    <details className="dash-data">
      <summary>Ver datos</summary>
      <div className="dash-table">
        <table>
          <thead><tr><th scope="col">Período</th><th scope="col">Vendido</th><th scope="col">Ventas</th><th scope="col">Antes</th></tr></thead>
          <tbody>{points.filter((entry) => entry.current !== null).map((entry) => <tr key={entry.title}>
            <th scope="row">{entry.title}</th><td>{wholeMoney(entry.current)}</td><td>{entry.sales}</td><td>{wholeMoney(entry.previous)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </div>;
}

function Figure({ label, value, note, children }) {
  return <div>
    <dt>{label}</dt>
    <dd><strong>{value}</strong>{children}{note && <small>{note}</small>}</dd>
  </div>;
}

// Lo que pide una decisión: cada producto abre su ficha de Stock.
function Decision({ title, figure, empty, count, products, limit, describe, onOpenStock }) {
  const [open, setOpen] = useState(false);
  if (!count) return <p className="dash-decision-empty">{empty}</p>;
  return <section className="dash-decision">
    <div className="dash-heading">
      <h2>{title} <strong>{figure}</strong></h2>
      {products.length > limit && <More open={open} onToggle={setOpen} subject={title} />}
    </div>
    <ul data-open={open || undefined}>{(open ? products : products.slice(0, limit)).map((product) => <li key={product.id}>
      <button type="button" onClick={() => onOpenStock(product.id)}>
        <span>{product.name}</span><small>{describe(product)}</small>
      </button>
    </li>)}</ul>
    {open && count > products.length && <small className="dash-decision-more">Se muestran {products.length} de {count}.</small>}
  </section>;
}

function More({ open, onToggle, subject }) {
  return <button type="button" className="dash-more" aria-expanded={open} onClick={() => onToggle(!open)}>
    {open ? "Ver menos" : "Ver más"}<span className="dash-sr"> de {subject}</span>
  </button>;
}

function Ranking({ title, rows, limit = 5, children }) {
  const [open, setOpen] = useState(false);
  return <section>
    <div className="dash-heading">
      <h2>{title}</h2>
      {children}
      {rows.length > limit && <More open={open} onToggle={setOpen} subject={title} />}
    </div>
    <ol className="dash-ranking">
      {rows.slice(0, open ? 50 : limit).map((row) => <li key={row.id}>
        <span className="dash-row-name">{row.name}{row.detail && <small>{row.detail}</small>}</span>
        <strong>{wholeMoney(row.value)}</strong>
        <Delta current={row.value} previous={row.previous ?? 0} />
      </li>)}
    </ol>
  </section>;
}

function WeekMap({ map }) {
  const [active, setActive] = useState(null);
  const shown = active ?? map.peak;
  const hours = map.rows[0].cells.map((cell) => cell.hour);
  return <>
    <div className="dash-map-scroll">
      <table className="dash-map" onPointerLeave={() => setActive(null)}>
        <thead><tr><td />{hours.map((hour) => <th key={hour} scope="col">{hour}</th>)}</tr></thead>
        <tbody>{map.rows.map((row) => <tr key={row.name}>
          <th scope="row" aria-label={row.name}>{row.short}</th>
          {row.cells.map((cell) => <td key={cell.hour} onPointerEnter={() => setActive({ ...cell, name: row.name })}
            data-active={(shown.name === row.name && shown.hour === cell.hour) || undefined}
            style={{ "--share": `${cell.average ? 12 + cell.average / map.max * 88 : 0}%` }}>
            <span className="dash-sr">{wholeMoney(cell.average)}</span>
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <p className="dash-map-note"><strong>{shown.name}, {shown.hour} a {shown.hour + 1} h</strong> · {wholeMoney(shown.average)} en promedio</p>
  </>;
}

function Report({ data, range, onOpenStock }) {
  const points = useMemo(() => chartPoints(data, range), [data, range]);
  const map = useMemo(() => weekMap(data, range), [data, range]);
  const [ranking, setRanking] = useState("sold");
  const { current, previous } = data;
  const average = current.sales ? current.revenue_cents / current.sales : 0;
  const margin = marginOf(current);
  const share = (value) => percent(value / current.revenue_cents);
  const products = ranking === "sold"
    ? data.products.map((product) => ({ id: product.product_id, name: product.name, value: product.revenue_cents, previous: product.previous_cents,
      detail: product.unit_type === "variable" ? "" : measure(product.quantity_milli, product.unit_type) }))
    : data.products.filter((product) => product.profit_cents !== null).sort((a, b) => b.profit_cents - a.profit_cents)
      .map((product) => ({ id: product.product_id, name: product.name, value: product.profit_cents,
        detail: `Margen ${marginOf(product) < 0 ? "−" : ""}${percent(marginOf(product) ?? 0)}` }));
  // Three rows for each of three decisions fit beside the figures; fewer decisions share that room.
  const pending = [data.running_out, data.below_cost, data.idle].filter((decision) => decision?.count > 0).length;
  const limit = Math.floor(9 / (pending || 1));

  return <>
    <div className="dash-top">
      <section className="web-card dash-summary" aria-label="Vendido">
        <div className="dash-sold">
          <span>Vendido</span>
          <strong>{wholeMoney(current.revenue_cents)}</strong>
          {previous.revenue_cents > 0
            ? <p><Delta current={current.revenue_cents} previous={previous.revenue_cents} /> contra {range.comparison} ({wholeMoney(previous.revenue_cents)})</p>
            : !current.sales && <p>Sin ventas en este período.</p>}
        </div>
        <dl className="dash-figures">
          {current.sales > 0 && <>
            <Figure label="Ventas" value={current.sales.toLocaleString("es-AR")}><Delta current={current.sales} previous={previous.sales} /></Figure>
            <Figure label="Promedio por venta" value={wholeMoney(average)}>
              <Delta current={average} previous={previous.sales ? previous.revenue_cents / previous.sales : 0} />
            </Figure>
            <Figure label="Ganancia estimada" value={margin === null ? "Sin costos" : wholeMoney(current.profit_cents)}
              note={margin !== null && (current.costed_cents < current.revenue_cents
                ? `sobre el ${percent(current.costed_cents / current.revenue_cents)} con costo`
                : `${percent(margin)} de lo vendido`)}>
              {margin !== null && <Delta current={current.profit_cents} previous={previous.profit_cents ?? 0} />}
            </Figure>
          </>}
          <Figure label="Mercadería en stock" value={wholeMoney(data.stock_value_cents)} note="a precio de costo" />
        </dl>
        {(current.sales > 0 || previous.sales > 0) && <SalesChart points={points} comparison={range.comparison} />}
      </section>

      <section className="web-card dash-decisions" aria-label="Para decidir hoy">
        <Decision title="Se acaban esta semana" onOpenStock={onOpenStock} limit={limit}
          count={data.running_out.count} products={data.running_out.products} figure={data.running_out.count}
          empty="Nada por reponer según lo que se vende."
          describe={(product) => `${product.stock_milli <= 0 ? "Sin stock" : `Quedan ${measure(product.stock_milli, product.unit_type)
            } · ${product.days_left < 1 ? "menos de un día" : `${product.days_left} ${product.days_left === 1 ? "día" : "días"}`}`
            }${product.usual_supplier ? ` · ${product.usual_supplier}` : ""}`} />
        <Decision title="Precio por debajo del costo" onOpenStock={onOpenStock} limit={limit}
          count={data.below_cost.count} products={data.below_cost.products} figure={data.below_cost.count}
          empty="Ningún producto activo se vende a pérdida."
          describe={(product) => `Precio ${wholeMoney(product.price_cents)} · costo ${wholeMoney(product.cost_cents)}`} />
        {data.idle && <Decision title="Sin ventas hace 30 días" onOpenStock={onOpenStock} limit={limit}
          count={data.idle.count} products={data.idle.products} figure={`${data.idle.count} · ${wholeMoney(data.idle.value_cents)}`}
          empty="Todo lo que hay en stock se está vendiendo."
          describe={(product) => `${measure(product.stock_milli, product.unit_type)} · ${wholeMoney(product.value_cents)} a costo`} />}
      </section>
    </div>

    {(current.sales > 0 || data.suppliers.length > 0 || data.returns.count > 0) && <div className="web-card dash-details">
      <div className="dash-column">
        {current.sales > 0 && <Ranking key={ranking} title="Productos" rows={products}>
          <div className="dash-switch" role="group" aria-label="Ordenar productos">
            <button type="button" aria-pressed={ranking === "sold"} onClick={() => setRanking("sold")}>Más vendidos</button>
            <button type="button" aria-pressed={ranking === "profit"} onClick={() => setRanking("profit")}>Más ganancia</button>
          </div>
          {!products.length && <p className="dash-decision-empty">Lo vendido no tiene costo cargado.</p>}
        </Ranking>}
        {map && <section>
          <div className="dash-heading"><h2>Cuándo se vende más</h2></div>
          <p className="dash-insight">El mejor día es el <strong>{map.bestDay.name.toLowerCase()}</strong>, con {wholeMoney(map.bestDay.average)} en promedio.
            {map.quietDay && <> El más flojo, el <strong>{map.quietDay.name.toLowerCase()}</strong>, con {wholeMoney(map.quietDay.average)}.</>}</p>
          <WeekMap map={map} />
        </section>}
      </div>
      <div className="dash-column">
        {current.sales > 0 && <>
          <Ranking title="Rubros" rows={data.categories.map((category) => ({ id: category.category, name: category.category, value: category.revenue_cents,
            previous: category.previous_cents, detail: share(category.revenue_cents)
              + (marginOf(category) === null ? "" : ` · margen ${marginOf(category) < 0 ? "−" : ""}${percent(marginOf(category))}`) }))} />
          <Ranking title="Medios de pago" rows={data.payments.map((pay) => ({ id: pay.method, name: PAYMENT_METHOD_LABELS[pay.method],
            value: pay.revenue_cents, previous: pay.previous_cents, detail: share(pay.revenue_cents) }))} />
          <Ranking title="Dueños" rows={data.owners.map((owner) => ({ id: owner.owner_slot ?? 0, name: ownerName(owner.owner_slot) || "Sin dueño",
            value: owner.revenue_cents, previous: owner.previous_cents,
            detail: `${owner.sales} ${owner.sales === 1 ? "venta" : "ventas"} · promedio ${wholeMoney(owner.revenue_cents / owner.sales)}` }))} />
        </>}
        {data.suppliers.length > 0 && <Ranking title="Compras por proveedor" rows={data.suppliers.map((supplier) => ({ id: supplier.name,
          name: supplier.name, value: supplier.amount_cents, detail: `${supplier.receipts} ${supplier.receipts === 1 ? "compra" : "compras"}` }))} />}
        {data.returns.count > 0 && <dl className="dash-figures">
          <Figure label="Anulaciones y devoluciones" value={wholeMoney(data.returns.refund_cents)} note={`${data.returns.count} en el período`} />
        </dl>}
      </div>
    </div>}
  </>;
}

export function Dashboard({ client, visible, onOpenStock }) {
  const titleId = useId();
  const today = businessToday();
  const [period, setPeriod] = useState("today");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const { from, to } = custom;
  const range = useMemo(() => periodRange(period, today, { from, to }), [period, today, from, to]);
  const loading = range && result?.range !== range;

  useEffect(() => {
    if (!visible || !range) return;
    const controller = new AbortController();
    getRealDashboard(client, range, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ range, data }); },
      () => { if (!controller.signal.aborted) setResult((previous) => ({ ...previous, range, error: true })); },
    );
    return () => controller.abort();
  }, [client, visible, range, attempt]);

  // The figures on screen always carry the range they were read with.
  const [shown, setShown] = useState(null);
  if (result?.data && !result.error && shown !== result) setShown(result);

  return <section className="dashboard" hidden={!visible} aria-labelledby={titleId}>
    <header className="dash-header">
      <h1 id={titleId}>Tablero</h1>
      <div className="dash-switch" role="group" aria-label="Período">
        {Object.entries(periods).map(([id, label]) => <button key={id} type="button" aria-pressed={period === id}
          onClick={() => {
            if (id === "custom" && range) setCustom({ from: range.from, to: range.to });
            setPeriod(id);
          }}>{label}</button>)}
      </div>
      {period === "custom" && <div className="dash-dates">
        <label>Desde<input type="date" value={from} max={to || today} onChange={(event) => setCustom({ from: event.target.value, to })} /></label>
        <label>Hasta<input type="date" value={to} min={from} max={today} onChange={(event) => setCustom({ from, to: event.target.value })} /></label>
      </div>}
    </header>
    {!range && <p className="web-error" role="alert">Elegí dos fechas con un año de diferencia como máximo.</p>}
    {result?.error && !loading && <p className="web-error" role="alert">No se pudo consultar el tablero.{" "}
      <button type="button" className="web-quiet" onClick={() => setAttempt(attempt + 1)}>Reintentar</button></p>}
    {shown ? <div className="dash-report" aria-busy={Boolean(loading)} data-loading={loading || undefined}>
      <Report data={shown.data} range={shown.range} onOpenStock={onOpenStock} />
    </div> : !result?.error && range && <p role="status">Cargando tablero…</p>}
  </section>;
}
