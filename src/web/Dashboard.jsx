import { useEffect, useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, CalendarCheck, HourglassMedium, Snowflake, Tag } from "@phosphor-icons/react";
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

// Etiqueta de góndola: el nombre arriba y la cifra en la franja dorada.
function Figure({ label, value, note, children }) {
  return <div className="dash-tag">
    <div className="dash-tag-name">
      <span>{label}</span>
      {note && <small>{note}</small>}
    </div>
    <p className="dash-tag-price"><strong>{value}</strong>{children}</p>
  </div>;
}

function Decision({ Icon, title, figure, empty, count, products, describe, onOpenStock }) {
  return <section className="dash-decision" data-alert={count > 0 || undefined}>
    <h3><Icon size={20} aria-hidden="true" />{title}</h3>
    {count ? <>
      <strong className="dash-decision-figure">{figure}</strong>
      <ul>{products.map((product) => <li key={product.id}>
        <button type="button" onClick={() => onOpenStock(product.id)}>
          <span>{product.name}</span><small>{describe(product)}</small>
        </button>
      </li>)}</ul>
      {count > products.length && <small className="dash-decision-more">Se muestran {products.length} de {count}.</small>}
    </> : <p className="dash-decision-empty">{empty}</p>}
  </section>;
}

// Filas de góndola: puesto, nombre con su barra de un solo color (el largo compara)
// e importe en la franja dorada.
function Ranking({ rows, limit = 8 }) {
  const [open, setOpen] = useState(false);
  const max = Math.max(...rows.map((row) => row.value));
  return <>
    <ol className="dash-ranking">
      {(open ? rows.slice(0, 50) : rows.slice(0, limit)).map((row, index) => <li key={row.id}>
        <span className="dash-rank" aria-hidden="true">{index + 1}</span>
        <div className="dash-row-name">
          <span>{row.name}</span>
          {row.detail && <small>{row.detail}</small>}
          <div className="dash-bar"><i style={{ width: `${max > 0 ? Math.max(0, row.value) / max * 100 : 0}%` }} /></div>
        </div>
        <div className="dash-row-price"><strong>{wholeMoney(row.value)}</strong><Delta current={row.value} previous={row.previous ?? 0} /></div>
      </li>)}
    </ol>
    {rows.length > limit && <button type="button" className="dash-more" onClick={() => setOpen(!open)}>{open ? "Ver menos" : "Ver más"}</button>}
  </>;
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
  const share = (value) => `${percent(value / current.revenue_cents)} de lo vendido`;
  const products = ranking === "sold"
    ? data.products.map((product) => ({ id: product.product_id, name: product.name, value: product.revenue_cents, previous: product.previous_cents,
      detail: product.unit_type === "variable" ? "" : measure(product.quantity_milli, product.unit_type) }))
    : data.products.filter((product) => product.profit_cents !== null).sort((a, b) => b.profit_cents - a.profit_cents)
      .map((product) => ({ id: product.product_id, name: product.name, value: product.profit_cents,
        detail: `Margen ${marginOf(product) < 0 ? "−" : ""}${percent(marginOf(product) ?? 0)}` }));

  return <>
    <section className="dash-hero" aria-label="Vendido">
      <div className="dash-hero-figure">
        <span className="dash-hero-label">Vendido</span>
        <strong>{wholeMoney(current.revenue_cents)}</strong>
        {previous.revenue_cents > 0 && <p><Delta current={current.revenue_cents} previous={previous.revenue_cents} /> contra {range.comparison}</p>}
        {previous.revenue_cents > 0 && <p>Antes: {wholeMoney(previous.revenue_cents)}</p>}
      </div>
      {current.sales || previous.sales ? <SalesChart points={points} comparison={range.comparison} />
        : <p className="dash-hero-empty">Sin ventas en este período.</p>}
    </section>

    <div className="dash-figures">
      <Figure label="Ventas" value={current.sales.toLocaleString("es-AR")}><Delta current={current.sales} previous={previous.sales} /></Figure>
      <Figure label="Promedio por venta" value={wholeMoney(average)}>
        <Delta current={average} previous={previous.sales ? previous.revenue_cents / previous.sales : 0} />
      </Figure>
      <Figure label="Ganancia estimada" value={margin === null ? "Sin costos" : wholeMoney(current.profit_cents)}
        note={margin !== null && (current.costed_cents < current.revenue_cents
          ? `Sobre el ${percent(current.costed_cents / current.revenue_cents)} de lo vendido, que tiene costo`
          : `${percent(margin)} de lo vendido`)}>
        {margin !== null && <Delta current={current.profit_cents} previous={previous.profit_cents ?? 0} />}
      </Figure>
      <Figure label="Mercadería en stock" value={wholeMoney(data.stock_value_cents)} note="A precio de costo" />
    </div>

    <h2 className="dash-heading">Para decidir hoy</h2>
    <div className="dash-decisions">
      <Decision Icon={HourglassMedium} title="Se acaban esta semana" onOpenStock={onOpenStock}
        count={data.running_out.count} products={data.running_out.products}
        figure={`${data.running_out.count} ${data.running_out.count === 1 ? "producto" : "productos"}`}
        empty="Nada por reponer según lo que se vende."
        describe={(product) => `${product.stock_milli <= 0 ? "Sin stock" : `Quedan ${measure(product.stock_milli, product.unit_type)}`
          } · ${product.days_left < 1 ? "menos de un día" : `${product.days_left} ${product.days_left === 1 ? "día" : "días"}`
          }${product.usual_supplier ? ` · ${product.usual_supplier}` : ""}`} />
      <Decision Icon={Tag} title="Precio por debajo del costo" onOpenStock={onOpenStock}
        count={data.below_cost.count} products={data.below_cost.products}
        figure={`${data.below_cost.count} ${data.below_cost.count === 1 ? "producto" : "productos"}`}
        empty="Ningún producto activo se vende a pérdida."
        describe={(product) => `Precio ${wholeMoney(product.price_cents)} · costo ${wholeMoney(product.cost_cents)}`} />
      {data.idle && <Decision Icon={Snowflake} title="Sin ventas hace 30 días" onOpenStock={onOpenStock}
        count={data.idle.count} products={data.idle.products} figure={`${wholeMoney(data.idle.value_cents)} parados`}
        empty="Todo lo que hay en stock se está vendiendo."
        describe={(product) => `${measure(product.stock_milli, product.unit_type)} · ${wholeMoney(product.value_cents)} a costo`} />}
    </div>

    <div className="dash-grid-cards">
      {map && <section className="web-card dash-wide dash-week">
        <div className="dash-shelf-heading"><h2>Cuándo se vende más</h2></div>
        <p className="dash-insight"><CalendarCheck size={20} aria-hidden="true" />
          <span>El mejor día es el <strong>{map.bestDay.name.toLowerCase()}</strong>, con {wholeMoney(map.bestDay.average)} en promedio.
            {map.quietDay && <> El más flojo, el <strong>{map.quietDay.name.toLowerCase()}</strong>, con {wholeMoney(map.quietDay.average)}.</>}</span></p>
        <WeekMap map={map} />
      </section>}
      <div className="dash-column">
        {current.sales > 0 && <section className="dash-shelf">
          <div className="dash-shelf-heading">
            <h2>Productos</h2>
            <div className="dash-switch" role="group" aria-label="Ordenar productos">
              <button type="button" aria-pressed={ranking === "sold"} onClick={() => setRanking("sold")}>Más vendidos</button>
              <button type="button" aria-pressed={ranking === "profit"} onClick={() => setRanking("profit")}>Más ganancia</button>
            </div>
          </div>
          {products.length ? <Ranking key={ranking} rows={products} /> : <p className="web-muted">Lo vendido no tiene costo cargado.</p>}
        </section>}
        {data.suppliers.length > 0 && <section className="dash-shelf">
          <div className="dash-shelf-heading"><h2>Compras por proveedor</h2></div>
          <Ranking rows={data.suppliers.map((supplier) => ({ id: supplier.name, name: supplier.name, value: supplier.amount_cents,
            detail: `${supplier.receipts} ${supplier.receipts === 1 ? "compra" : "compras"}` }))} />
        </section>}
      </div>
      <div className="dash-column">
        {current.sales > 0 && <>
          <section className="dash-shelf">
            <div className="dash-shelf-heading"><h2>Rubros</h2></div>
            <Ranking rows={data.categories.map((category) => ({ id: category.category, name: category.category, value: category.revenue_cents,
              previous: category.previous_cents, detail: share(category.revenue_cents)
                + (marginOf(category) === null ? "" : ` · margen ${marginOf(category) < 0 ? "−" : ""}${percent(marginOf(category))}`) }))} />
          </section>
          <section className="dash-shelf">
            <div className="dash-shelf-heading"><h2>Medios de pago</h2></div>
            <Ranking rows={data.payments.map((pay) => ({ id: pay.method, name: PAYMENT_METHOD_LABELS[pay.method], value: pay.revenue_cents,
              previous: pay.previous_cents, detail: share(pay.revenue_cents) }))} />
          </section>
          <section className="dash-shelf">
            <div className="dash-shelf-heading"><h2>Dueños</h2></div>
            <Ranking rows={data.owners.map((owner) => ({ id: owner.owner_slot ?? 0, name: ownerName(owner.owner_slot) || "Sin dueño",
              value: owner.revenue_cents, previous: owner.previous_cents,
              detail: `${owner.sales} ${owner.sales === 1 ? "venta" : "ventas"} · promedio ${wholeMoney(owner.revenue_cents / owner.sales)}` }))} />
          </section>
        </>}
        {data.returns.count > 0 && <Figure label="Anulaciones y devoluciones" value={wholeMoney(data.returns.refund_cents)}
          note={`${data.returns.count} en el período`} />}
      </div>
    </div>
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
