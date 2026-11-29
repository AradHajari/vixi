// Bulk operations (query), ShopifyQL and a few empty-but-valid roots.
import { Kind, parse, validate, getNamedType, isObjectType, TypeInfo, visit, visitWithTypeInfo, type DocumentNode, type OperationDefinitionNode } from "graphql";
import { hooks, M, Q, R, type Ctx } from "../registry.js";
import { getSchema } from "../schema.js";
import { DAY, iso, num, round2, type Rec } from "../util.js";
import { listRoot, numId, payload, ue } from "./util.js";

/* ------------------------------ bulk operations ------------------------------ */

const isConn = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v) && (Array.isArray((v as Rec).edges) || Array.isArray((v as Rec).nodes)) && !("shopMoney" in (v as Rec));
const connNodes = (c: Rec): Rec[] => (c.nodes ?? c.edges.map((e: Rec) => e.node));

export function toJsonl(data: Rec): { lines: string[]; roots: number } {
  const out: Rec[] = [];
  let roots = 0;
  const processNode = (n: Rec, parentId: string | null): void => {
    const line: Rec = {};
    const kids: Rec[] = [];
    for (const [k, v] of Object.entries(n)) {
      if (isConn(v)) kids.push(v);
      else line[k] = v;
    }
    if (parentId) line.__parentId = parentId; else roots++;
    out.push(line);
    for (const c of kids) for (const child of connNodes(c)) processNode(child, n.id ?? null);
  };
  for (const v of Object.values(data ?? {})) if (isConn(v)) for (const n of connNodes(v)) processNode(n, null);
  return { lines: out.map((l) => JSON.stringify(l)), roots };
}

function countConnections(doc: DocumentNode): number {
  const schema = getSchema();
  const info = new TypeInfo(schema);
  let n = 0;
  visit(doc, visitWithTypeInfo(info, { Field() { const t = info.getType(); if (t && isObjectType(getNamedType(t)) && getNamedType(t).name.endsWith("Connection")) n++; } }));
  return n;
}

function completeBulk(ctx: Ctx, op: Rec): void {
  const core = ctx.core;
  const doc = parse(op.query);
  const def = doc.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION)!;
  const { result } = hooks.runExecution!(core, doc, def, null, null, true);
  const at = ctx.store.stamp();
  const errs = result.errors as Array<{ extensions?: Rec; message: string }> | undefined;
  if (errs?.length && !result.data) {
    op.status = "FAILED"; op.errorCode = errs.some((e) => e.extensions?.code === "ACCESS_DENIED") ? "ACCESS_DENIED" : "INTERNAL_SERVER_ERROR"; op.completedAt = at;
    return;
  }
  const { lines, roots } = toJsonl(result.data);
  op.status = "COMPLETED"; op.completedAt = at; op.objectCount = String(lines.length); op.rootObjectCount = String(roots);
  if (lines.length) {
    const body = lines.join("\n") + "\n";
    const nid = numId(op.id);
    ctx.store.bulkFiles.set(nid, body);
    op.url = `${core.baseUrl}/__mock/bulk/${nid}.jsonl`;
    op.fileSize = String(Buffer.byteLength(body));
  }
}

hooks.bulkAdvance = (ctx, id) => {
  const op = ctx.store.get("bulkOperations", id);
  if (!op) return null;
  if (op.status === "CREATED" || op.status === "RUNNING") {
    op.polls++;
    if (op.polls > ctx.core.bulkPolls) completeBulk(ctx, op); else op.status = "RUNNING";
  }
  return op;
};

M("bulkOperationRunQuery", (_s, a, ctx) => {
  const st = ctx.store;
  const fail = (m: string, code = "INVALID") => payload({ bulkOperation: null }, [{ field: ["query"], message: m, code }]);
  let doc: DocumentNode;
  try { doc = parse(a.query); } catch (e: any) { return fail(`Parse error: ${e.message}`); }
  const defs = doc.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
  if (defs.length !== 1 || defs[0]!.operation !== "query") return fail("Bulk queries must contain exactly one query operation.");
  const errs = validate(getSchema(), doc);
  if (errs.length) return fail(errs[0]!.message);
  if (countConnections(doc) < 1) return fail("Bulk queries must contain at least one connection.");
  const running = st.list("bulkOperations").find((o) => o.type === "QUERY" && (o.status === "CREATED" || o.status === "RUNNING"));
  if (running) return payload({ bulkOperation: null }, [{ field: null, message: `A bulk query operation for this app and shop is already in progress: ${running.id}.`, code: "OPERATION_IN_PROGRESS" }]);
  const id = st.newId("BulkOperation");
  const op = st.put("bulkOperations", {
    __typename: "BulkOperation", id, status: "CREATED", type: "QUERY", query: a.query, createdAt: st.stamp(), completedAt: null, url: null, partialDataUrl: null, fileSize: null,
    objectCount: "0", rootObjectCount: "0", errorCode: null, polls: 0,
  });
  return payload({ bulkOperation: op });
});
Q("currentBulkOperation", (_s, a, ctx) => {
  const ops = ctx.store.list("bulkOperations").filter((o) => o.type === (a.type ?? "QUERY"));
  const op = ops.at(-1);
  return op ? hooks.bulkAdvance!(ctx, op.id) : null;
});
Q("bulkOperation", (_s, a, ctx) => hooks.bulkAdvance!(ctx, a.id));
Q("bulkOperations", (_s, a, ctx, info) => {
  for (const o of ctx.store.list("bulkOperations")) hooks.bulkAdvance!(ctx, o.id);
  return listRoot(ctx, info, a, ctx.store.list("bulkOperations"), { status: (o: Rec) => o.status, operation_type: (o: Rec) => o.type, created_at: (o: Rec) => o.createdAt, id: (o: Rec) => numId(o.id) }, (o) => [o.query], { CREATED_AT: (o) => o.createdAt }, "CREATED_AT");
});
M("bulkOperationCancel", (_s, a, ctx) => {
  const op = ctx.store.get("bulkOperations", a.id);
  if (!op) return payload({ bulkOperation: null }, [ue(["id"], "Bulk operation does not exist")]);
  if (op.status === "CREATED" || op.status === "RUNNING") { op.status = "CANCELED"; op.completedAt = ctx.store.stamp(); }
  return payload({ bulkOperation: op });
});
R("BulkOperation.objectCount", (o) => o.objectCount);

/* ------------------------------ ShopifyQL ------------------------------ */

const MONEY_METRICS = new Set(["total_sales", "gross_sales", "net_sales", "discounts", "returns", "taxes", "shipping_charges", "average_order_value", "gross_profit"]);
const METRICS = new Set([...MONEY_METRICS, "orders", "net_items_sold", "quantity_ordered", "customers"]);

function clauses(q: string): Record<string, string> {
  const re = /\b(FROM|SHOW|GROUP BY|SINCE|UNTIL|DURING|ORDER BY|LIMIT|TIMESERIES|VISUALIZE|WHERE|COMPARE TO)\b/gi;
  const marks: Array<{ k: string; i: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) marks.push({ k: m[1]!.toUpperCase(), i: m.index, end: m.index + m[0].length });
  const out: Record<string, string> = {};
  marks.forEach((mk, n) => { out[mk.k] = q.slice(mk.end, marks[n + 1]?.i ?? q.length).trim(); });
  return out;
}

export function runShopifyql(ctx: Ctx, raw: string): { parseErrors: string[]; tableData: Rec | null } {
  const q = raw.replace(/\s+/g, " ").trim();
  const err = (m: string) => ({ parseErrors: [m], tableData: null });
  if (!/^FROM\b/i.test(q)) return err(`Parse error: expected FROM at position 0, got "${q.split(" ")[0] ?? ""}"`);
  const c = clauses(q);
  const table = (c.FROM ?? "").split(" ")[0]!.toLowerCase();
  if (!c.SHOW) return err("Parse error: expected SHOW clause");
  const show = c.SHOW.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const group = (c["GROUP BY"] ?? (c.TIMESERIES ? c.TIMESERIES.split(" ")[0]! : "")).toLowerCase().split(" ")[0]!;
  const limit = c.LIMIT ? Number(c.LIMIT) : undefined;
  const since = c.SINCE ?? c.DURING ?? "-30d";
  const sm = /-(\d+)\s*(d|days?|w|weeks?|m|months?)/i.exec(since);
  const days = sm ? Number(sm[1]) * (/^w/i.test(sm[2]!) ? 7 : /^m/i.test(sm[2]!) ? 30 : 1) : /month/i.test(since) ? 30 : /week/i.test(since) ? 7 : /today|yesterday/i.test(since) ? 1 : 30;
  const from = ctx.now() - days * DAY;
  const orders = ctx.store.list("orders").filter((o) => !o.cancelledAt && Date.parse(o.createdAt) >= from);

  if (table === "sessions") {
    const bad = show.find((s) => !["sessions", "conversion_rate", "visitors"].includes(s));
    if (bad) return err(`Parse error: unknown column "${bad}" for table sessions`);
    const buckets = bucketKeys(group || "day", from, ctx.now());
    const rows = buckets.map((b, i) => {
      const n = orders.filter((o) => bucketOf(group || "day", o.createdAt) === b).length;
      const sessions = 120 + ((i * 37) % 60) + n * 25;
      return { day: b, sessions: String(sessions), visitors: String(Math.round(sessions * 0.8)), conversion_rate: String(round2(sessions ? n / sessions : 0)) };
    });
    return { parseErrors: [], tableData: table_(group || "day", show, rows) };
  }
  if (table !== "sales" && table !== "orders") return err(`Parse error: unknown table "${table}". Supported: sales, sessions`);
  const unknown = show.find((s) => !METRICS.has(s));
  if (unknown) return err(`Parse error: unknown column "${unknown}" for table ${table}`);
  type Acc = { gross: number; disc: number; ret: number; ship: number; tax: number; orders: number; items: number; custs: Set<string> };
  const mk = (): Acc => ({ gross: 0, disc: 0, ret: 0, ship: 0, tax: 0, orders: 0, items: 0, custs: new Set() });
  const groups = new Map<string, Acc>();
  const dim = group === "product_title" || group === "product_type" || group === "product_vendor" ? group : null;
  for (const o of orders) {
    const refunded = num(o.totalRefundedSet.shopMoney.amount);
    if (dim) {
      for (const l of o.lineItems as Rec[]) {
        const p = ctx.store.get("products", l.productId);
        const key = dim === "product_title" ? l.title : dim === "product_type" ? p?.productType ?? "" : p?.vendor ?? "";
        const a = groups.get(key) ?? mk();
        a.gross += l.unitPrice * l.quantity; a.items += l.currentQuantity; a.orders += 1; groups.set(key, a);
      }
      continue;
    }
    const key = group && ["day", "week", "month"].includes(group) ? bucketOf(group, o.createdAt) : "__all__";
    const a = groups.get(key) ?? mk();
    a.gross += o.lineItems.reduce((s: number, l: Rec) => s + l.unitPrice * l.quantity, 0);
    a.disc += o.discountTotal ?? 0; a.ret += refunded; a.ship += o.shippingPrice ?? 0; a.tax += num(o.totalTaxSet.shopMoney.amount);
    a.orders += 1; a.items += o.subtotalLineItemsQuantity ?? 0; if (o.customerId) a.custs.add(o.customerId);
    groups.set(key, a);
  }
  if (group && !dim && !["day", "week", "month"].includes(group)) return err(`Parse error: unknown GROUP BY dimension "${group}"`);
  if (!group || group === "") { if (!groups.size) groups.set("__all__", mk()); }
  else if (["day", "week", "month"].includes(group)) for (const b of bucketKeys(group, from, ctx.now())) if (!groups.has(b)) groups.set(b, mk());
  const val = (a: Acc, m: string): string => {
    const net = a.gross - a.disc - a.ret;
    switch (m) {
      case "gross_sales": return a.gross.toFixed(2);
      case "discounts": return (-a.disc).toFixed(2);
      case "returns": return (-a.ret).toFixed(2);
      case "net_sales": return net.toFixed(2);
      case "shipping_charges": return a.ship.toFixed(2);
      case "taxes": return a.tax.toFixed(2);
      case "total_sales": return (net + a.ship + a.tax).toFixed(2);
      case "average_order_value": return (a.orders ? (net + a.ship + a.tax) / a.orders : 0).toFixed(2);
      case "orders": return String(a.orders);
      case "net_items_sold": case "quantity_ordered": return String(a.items);
      case "customers": return String(a.custs.size);
      default: return "0";
    }
  };
  let rows = [...groups.entries()].map(([k, a]) => {
    const row: Rec = {};
    if (group) row[group] = k;
    for (const m of show) row[m] = val(a, m);
    return row;
  });
  if (group && ["day", "week", "month"].includes(group)) rows.sort((x, y) => String(x[group]).localeCompare(String(y[group])));
  const ob = c["ORDER BY"]?.split(" ");
  if (ob?.[0] && rows[0] && ob[0].toLowerCase() in rows[0]) {
    const col = ob[0].toLowerCase(), desc = /desc/i.test(ob[1] ?? "");
    rows.sort((x, y) => (num(x[col]) - num(y[col])) * (desc ? -1 : 1) || String(x[col]).localeCompare(String(y[col])));
  }
  if (limit != null) rows = rows.slice(0, limit);
  return { parseErrors: [], tableData: table_(group, show, rows) };
}

function table_(group: string, show: string[], rows: Rec[]): Rec {
  const colType = (m: string) => (MONEY_METRICS.has(m) ? "MONEY" : m === "conversion_rate" ? "PERCENT" : ["orders", "net_items_sold", "quantity_ordered", "customers", "sessions", "visitors"].includes(m) ? "INTEGER" : "STRING");
  const dimType = group === "day" ? "DAY_TIMESTAMP" : group === "week" ? "WEEK_TIMESTAMP" : group === "month" ? "MONTH_TIMESTAMP" : "STRING";
  const columns = [...(group ? [{ __typename: "ShopifyqlTableDataColumn", name: group, dataType: dimType, displayName: group.replace(/_/g, " ").replace(/^./, (s) => s.toUpperCase()), subType: null }] : []),
    ...show.map((m) => ({ __typename: "ShopifyqlTableDataColumn", name: m, dataType: colType(m), displayName: m.replace(/_/g, " ").replace(/^./, (s) => s.toUpperCase()), subType: null }))];
  return { __typename: "ShopifyqlTableData", columns, rows };
}
function bucketOf(group: string, createdAt: string): string {
  const d = new Date(createdAt);
  if (group === "month") return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).slice(0, 10);
  if (group === "week") { const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); const dow = (new Date(t).getUTCDay() + 6) % 7; return iso(t - dow * DAY).slice(0, 10); }
  return createdAt.slice(0, 10);
}
function bucketKeys(group: string, from: number, to: number): string[] {
  const keys: string[] = [];
  for (let t = from; t <= to + DAY - 1; t += group === "month" ? 28 * DAY : group === "week" ? 7 * DAY : DAY) {
    const k = bucketOf(group, iso(t));
    if (!keys.includes(k)) keys.push(k);
  }
  return keys;
}

Q("shopifyqlQuery", (_s, a, ctx) => ({ __typename: "ShopifyqlQueryResponse", ...runShopifyql(ctx, a.query) }), ["read_reports"]);

/* ------------------------------ harmless empties ------------------------------ */

Q("webhookSubscriptions", () => []);
Q("publicApiVersions", () => [{ __typename: "ApiVersion", handle: "2026-04", displayName: "2026-04 (Latest)", supported: true }]);
