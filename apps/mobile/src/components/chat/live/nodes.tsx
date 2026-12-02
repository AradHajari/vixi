// The live card catalogue (vixi-ui/1) as native views. Layout and content nodes are quiet and grouped like iOS lists;
// inputs are Apple-like (segmented control for 2-3 short options, list rows with checkmarks otherwise, switches,
// sheets for long pickers). Long content opens in the app's bottom sheet, never a nested scroll in the thread.
import type { UiCompareOption, UiField, UiNode, UiStepStatus } from "@hermes/protocol";
import { nodeText, safeUiUrl } from "@hermes/protocol";
import { Fragment, memo, useState } from "react";
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { borderW, colors, font, height, radius, size, space, themed, weight } from "@/theme";
import { Glyph, GlyphTile, toolGlyph } from "../../Glyph";
import { GraphBlock } from "../../learn/Graph";
import { Markdown } from "../../Markdown";
import { CHROME_MAX_SCALE, CheckMark, Field, hitSlopFor, Pill, Press, Segmented, Sheet, SheetOption, speak, tap, Toggle, styles as ui } from "../../ui";
import { FileImage } from "../FileCard";
import { Spinner } from "../ToolGroup";
import { CommitGraph } from "./CommitGraph";
import { DiffRow } from "./Diff";
import { ActionBar } from "./ActionBar";
import { errorText, useCard } from "./scope";
import { clampItems, segmentedFor, tablePreview } from "./logic";
import { lt } from "./strings";

export const LiveNodes = memo(function LiveNodes({ nodes }: { nodes: UiNode[] }) {
  return <>{nodes.map((n, i) => <Fragment key={n.id ?? `${n.type}${i}`}><LiveNode n={n} /></Fragment>)}</>;
});

function LiveNode({ n }: { n: UiNode }) {
  switch (n.type) {
    case "section": return <Section title={n.title}>{n.children}</Section>;
    case "row": return <RowNode n={n} />;
    case "divider": return <View style={s.divider} />;
    case "text": return <Markdown text={n.md} size="sm" tight />;
    case "keyvalue": return <KeyValue items={n.items} />;
    case "list": return <ListNode items={n.items} ordered={!!n.ordered} />;
    case "table": return <TableNode columns={n.columns} rows={n.rows} />;
    case "image": return <ImageNode src={n.src} alt={n.alt} />;
    case "graph": return <GraphBlock body={JSON.stringify(n.graph)} complete />;
    case "progress": return <Progress steps={n.steps} />;
    case "timeline": return <Timeline items={n.items} />;
    case "choice": return <Choice n={n} />;
    case "compare": return <Compare n={n} />;
    case "form": return <Form fields={n.fields} />;
    case "buttons": return <Buttons actions={n.actions} />;
    case "diff": return <DiffRow n={n} />;
    case "commit_graph": return <CommitGraph branches={n.branches} commits={n.commits} />;
    // Newer nodes (web draws them in full; here they degrade without losing content or the answer flow):
    // containers show their parts one after another, the two inputs reuse the choice rows, the rest is plain text.
    case "tabs": return <>{n.tabs.map((t) => <Section key={t.id} title={t.label}>{t.children}</Section>)}</>;
    case "accordion": return <>{n.items.map((t, i) => <Section key={t.id ?? i} title={t.title}>{t.children}</Section>)}</>;
    case "columns": return <>{n.columns.map((c, i) => <LiveNodes key={i} nodes={c.children} />)}</>;
    case "calendar_slots": return <Choice n={{ type: "choice", id: n.id, label: n.label, action: n.action, options: n.slots.map((x) => ({ id: x.id, label: `${x.day} ${x.time}`, detail: x.detail })) }} />;
    case "checklist": return <Choice n={{ type: "choice", id: n.id, label: n.label, multi: true, options: n.items }} />;
    case "stat": return <Stat items={n.items} />;
    case "meter": return <Meter n={n} />;
    case "price_breakdown": return <Price n={n} />;
    case "grid": return <GridNode items={n.items} />;
    case "callout": return <Callout n={n} />;
    case "quote": return <Quote n={n} />;
    case "code": return <CodeNode n={n} />;
    case "link": return <LinkNode n={n} />;
    case "gallery": return <Gallery items={n.items} />;
    case "media": return <MediaNode n={n} />;
    case "avatar_list": return <AvatarList items={n.items} />;
    case "steps_guide": return <StepsGuide steps={n.steps} />;
    default: { const text = nodeText(n); return text ? <Text style={s.rowDetail} selectable>{text}</Text> : null; }
  }
}

function Buttons({ actions }: { actions: Extract<UiNode, { type: "buttons" }>["actions"] }) {
  return useCard().spec.done ? null : <ActionBar actions={actions} />;
}

function Section({ title, children }: { title?: string; children: UiNode[] }) {
  return (
    <View style={s.section}>
      {title ? <Text style={s.sectionTitle} accessibilityRole="header" maxFontSizeMultiplier={CHROME_MAX_SCALE}>{title}</Text> : null}
      <LiveNodes nodes={children} />
    </View>
  );
}

function More({ n }: { n: number }) {
  return n ? <Text style={s.more}>{lt("more", { n })}</Text> : null;
}

function RowNode({ n }: { n: Extract<UiNode, { type: "row" }> }) {
  const { actions, act, locked } = useCard();
  const action = n.action ? actions.get(n.action) : undefined;
  const body = (
    <View style={s.row}>
      {n.icon ? <GlyphTile name={toolGlyph(n.icon)} size={24} color={colors.textDim} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.rowTitle}>{n.title}</Text>
        {n.detail ? <Text style={s.rowDetail}>{n.detail}</Text> : null}
      </View>
      {n.value ? <Text style={s.rowValue} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{n.value}</Text> : null}
      {action ? <Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} /> : null}
    </View>
  );
  if (!action) return <View accessible accessibilityLabel={speak(n.title, n.detail, n.value)}>{body}</View>;
  return (
    <Press onPress={() => act(action)} disabled={locked || action.disabled} accessibilityLabel={speak(n.title, n.detail, n.value)} accessibilityHint={action.label} testID={`live-row-${n.id ?? n.title}`}>
      {body}
    </Press>
  );
}

function KeyValue({ items }: { items: { k: string; v: string }[] }) {
  const { compact } = useCard();
  const { shown, rest } = clampItems(items, compact);
  return (
    <View>
      {shown.map((it, i) => (
        <View key={i} style={[s.kv, i > 0 && s.sep]} accessible accessibilityLabel={`${it.k}: ${it.v}`}>
          <Text style={s.kvKey}>{it.k}</Text>
          <Text style={s.kvVal} selectable>{it.v}</Text>
        </View>
      ))}
      <More n={rest} />
    </View>
  );
}

function ListNode({ items, ordered }: { items: string[]; ordered: boolean }) {
  const { compact } = useCard();
  const { shown, rest } = clampItems(items, compact);
  return (
    <View style={{ gap: space(1) }}>
      {shown.map((it, i) => (
        <View key={i} style={s.li}>
          {ordered ? <Text style={s.liNum}>{`${i + 1}.`}</Text> : <View style={s.liDot} />}
          <Text style={s.liText}>{it}</Text>
        </View>
      ))}
      <More n={rest} />
    </View>
  );
}

function TableNode({ columns, rows }: { columns: string[]; rows: string[][] }) {
  const [open, setOpen] = useState(false);
  const p = tablePreview(columns, rows);
  return (
    <View>
      <View style={s.table}>
        <View style={[s.tr, s.th]}>{columns.slice(0, p.cols).map((c, i) => <Text key={i} style={[s.td, s.thText]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{c}</Text>)}</View>
        {p.rows.map((r, i) => (
          <View key={i} style={[s.tr, i > 0 && s.sep]} accessible accessibilityLabel={r.slice(0, p.cols).map((cell, j) => `${columns[j]}: ${cell}`).join(", ")}>
            {r.slice(0, p.cols).map((cell, j) => <Text key={j} style={s.td} numberOfLines={2}>{cell}</Text>)}
          </View>
        ))}
      </View>
      {p.overflow ? (
        <OpenRow label={lt("showRows", { n: rows.length })} onPress={() => setOpen(true)} testID="live-table-open" />
      ) : null}
      <Sheet open={open} onClose={() => setOpen(false)} testID="live-table-sheet">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingBottom: space(4) }}>
          <View>
            <View style={[s.tr, s.th]}>{columns.map((c, i) => <Text key={i} style={[s.tdWide, s.thText]}>{c}</Text>)}</View>
            {rows.map((r, i) => (
              <View key={i} style={[s.tr, s.sep]} accessible accessibilityLabel={r.map((cell, j) => `${columns[j]}: ${cell}`).join(", ")}>
                {r.map((cell, j) => <Text key={j} style={s.tdWide} selectable>{cell}</Text>)}
              </View>
            ))}
          </View>
        </ScrollView>
      </Sheet>
    </View>
  );
}

/** A grouped-list row that opens something (sheet, overlay): label, chevron. */
export function OpenRow({ label, value, onPress, testID, icon }: { label: string; value?: string; onPress: () => void; testID?: string; icon?: Parameters<typeof GlyphTile>[0]["name"] }) {
  return (
    <Press onPress={onPress} style={s.open} accessibilityLabel={speak(label, value)} accessibilityHint={lt("opens")} testID={testID}>
      <View style={s.openInner}>
        {icon ? <GlyphTile name={icon} size={24} color={colors.textDim} /> : null}
        <Text style={s.openText} numberOfLines={2}>{label}</Text>
        {value ? <Text style={s.rowValue} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{value}</Text> : null}
        <Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} />
      </View>
    </Press>
  );
}

function ImageNode({ src, alt }: { src: string; alt: string }) {
  if (!safeUiUrl(src)) return null;
  if (src.startsWith("vixi-file:")) return <FileImage id={src.slice("vixi-file:".length)} alt={alt} />;
  return <Image source={{ uri: src }} style={s.img} resizeMode="cover" accessible accessibilityLabel={alt} accessibilityRole="image" />;
}

type N<T extends UiNode["type"]> = Extract<UiNode, { type: T }>;
const toneText = (t?: string) => (t === "success" ? colors.successText : t === "warning" ? colors.warnText : t === "danger" ? colors.dangerText : colors.text);
const toneFill = (t?: string) => (t === "success" ? colors.success : t === "warning" ? colors.warning : t === "danger" ? colors.danger : colors.accent);
const toneSoft = (t?: string) => (t === "success" ? colors.successSoft : t === "warning" ? colors.warnSoft : t === "danger" ? colors.dangerSoft : colors.accentSoft);
const open = (url: string) => { if (safeUiUrl(url) && !url.startsWith("vixi-file:")) void Linking.openURL(url).catch(() => {}); };

/** Big numbers side by side (two per row on a phone). */
function Stat({ items }: { items: N<"stat">["items"] }) {
  return (
    <View style={s.statWrap}>
      {items.map((it, i) => (
        <View key={it.id ?? i} style={s.stat} accessible accessibilityLabel={speak(it.label, it.value, it.delta, it.detail)}>
          <Text style={s.statLabel} numberOfLines={1}>{it.label}</Text>
          <Text style={s.statValue} numberOfLines={1} adjustsFontSizeToFit>{it.value}</Text>
          {it.delta ? <Text style={[s.statDelta, { color: toneText(it.tone) }]} numberOfLines={1}>{it.delta}</Text> : null}
          {it.detail ? <Text style={s.rowDetail} numberOfLines={2}>{it.detail}</Text> : null}
        </View>
      ))}
    </View>
  );
}

/** A labelled bar (a ring on the web draws as the same bar here). */
function Meter({ n }: { n: N<"meter"> }) {
  const max = n.max && n.max > 0 ? n.max : 100;
  const pct = Math.max(0, Math.min(1, n.value / max));
  const shown = n.display ?? `${Math.round(pct * 100)}%`;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={n.label} accessibilityValue={{ min: 0, max, now: n.value, text: shown }}>
      <View style={s.meterHead}>
        <Text style={s.rowTitle} numberOfLines={1}>{n.label}</Text>
        <Text style={s.rowValue} numberOfLines={1}>{shown}</Text>
      </View>
      <View style={s.bar}><View style={[s.fill, { width: `${pct * 100}%`, backgroundColor: toneFill(n.tone) }]} /></View>
    </View>
  );
}

function Price({ n }: { n: N<"price_breakdown"> }) {
  return (
    <View>
      {n.items.map((it, i) => (
        <View key={i} style={[s.kv, i > 0 && s.sep]} accessible accessibilityLabel={speak(it.label, it.amount, it.detail)}>
          <View style={{ flex: 1 }}>
            <Text style={s.liText}>{it.label}</Text>
            {it.detail ? <Text style={s.rowDetail}>{it.detail}</Text> : null}
          </View>
          <Text style={s.priceAmt}>{it.amount}</Text>
        </View>
      ))}
      <View style={[s.kv, s.sep]} accessible accessibilityLabel={speak(n.total.label ?? lt("total"), n.total.amount)}>
        <Text style={[s.priceTotal, { flex: 1 }]}>{n.total.label ?? lt("total")}</Text>
        <Text style={s.priceTotal}>{n.total.amount}</Text>
      </View>
      {n.note ? <Text style={s.rowDetail}>{n.note}</Text> : null}
    </View>
  );
}

function GridNode({ items }: { items: N<"grid">["items"] }) {
  return (
    <View style={s.statWrap}>
      {items.map((it, i) => (
        <View key={it.id ?? i} style={s.gridItem} accessible accessibilityLabel={speak(it.title, it.value, it.detail)}>
          {it.icon ? <GlyphTile name={toolGlyph(it.icon)} size={24} color={colors.textDim} /> : null}
          <Text style={s.rowTitle} numberOfLines={2}>{it.title}</Text>
          {it.value ? <Text style={s.cmpPrice} numberOfLines={1}>{it.value}</Text> : null}
          {it.detail ? <Text style={s.rowDetail} numberOfLines={3}>{it.detail}</Text> : null}
        </View>
      ))}
    </View>
  );
}

function Callout({ n }: { n: N<"callout"> }) {
  return (
    <View style={[s.callout, { backgroundColor: toneSoft(n.tone) }]} accessibilityRole={n.tone === "danger" || n.tone === "warning" ? "alert" : undefined}>
      {n.title ? <Text style={[s.rowTitle, { color: toneText(n.tone === "info" ? undefined : n.tone) }]}>{n.title}</Text> : null}
      <Markdown text={n.md} size="sm" tight />
    </View>
  );
}

function Quote({ n }: { n: N<"quote"> }) {
  return (
    <View style={s.quote}>
      <Text style={s.quoteText} selectable>{n.text}</Text>
      {n.by || n.source ? <Text style={s.rowDetail}>{[n.by, n.source].filter(Boolean).join(", ")}</Text> : null}
    </View>
  );
}

function CodeNode({ n }: { n: N<"code"> }) {
  return (
    <View style={s.code}>
      {n.title || n.language ? <Text style={s.codeHead} numberOfLines={1}>{n.title ?? n.language}</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: space(3) }}>
        <Text style={s.codeText} selectable>{n.code}</Text>
      </ScrollView>
    </View>
  );
}

function LinkNode({ n }: { n: N<"link"> }) {
  if (!safeUiUrl(n.url)) return null;
  let host = n.url; try { host = new URL(n.url).host; } catch { /* keep */ }
  return (
    <Press onPress={() => open(n.url)} style={s.open} role="link" accessibilityLabel={speak(n.title, n.description, host)} testID="live-link">
      <View style={s.openInner}>
        <GlyphTile name="globe" size={24} color={colors.textDim} />
        <View style={{ flex: 1 }}>
          <Text style={s.openText} numberOfLines={2}>{n.title}</Text>
          <Text style={s.rowDetail} numberOfLines={1}>{n.description ? `${host} · ${n.description}` : host}</Text>
        </View>
        <Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} />
      </View>
    </Press>
  );
}

function Gallery({ items }: { items: N<"gallery">["items"] }) {
  const ok = items.filter((x) => safeUiUrl(x.src));
  if (!ok.length) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2) }}>
      {ok.map((it, i) => (
        <View key={i} style={s.galItem}>
          {it.src.startsWith("vixi-file:") ? <FileImage id={it.src.slice("vixi-file:".length)} alt={it.alt} />
            : <Image source={{ uri: it.src }} style={s.galImg} resizeMode="cover" accessible accessibilityLabel={it.alt} accessibilityRole="image" />}
          {it.caption ? <Text style={s.rowDetail} numberOfLines={2}>{it.caption}</Text> : null}
        </View>
      ))}
    </ScrollView>
  );
}

/** Video and audio open in the system player (no inline player in the thread). */
function MediaNode({ n }: { n: N<"media"> }) {
  if (!safeUiUrl(n.src)) return null;
  return <OpenRow label={n.title ?? lt(n.kind === "video" ? "playVideo" : "playAudio")} icon={n.kind === "video" ? "image" : "bolt"} onPress={() => open(n.src)} testID="live-media" />;
}

const PRESENCE_KEY = { online: "presenceOnline", away: "presenceAway", busy: "presenceBusy", offline: "presenceOffline" } as const;
const PRESENCE = { online: () => colors.success, away: () => colors.warning, busy: () => colors.danger, offline: () => colors.borderStrong } as const;

function AvatarList({ items }: { items: N<"avatar_list">["items"] }) {
  const { compact } = useCard();
  const { shown, rest } = clampItems(items, compact);
  return (
    <View>
      {shown.map((it, i) => (
        <View key={i} style={[s.row, i > 0 && s.sep]} accessible accessibilityLabel={speak(it.name, it.detail, it.status ? lt(PRESENCE_KEY[it.status]) : undefined)}>
          <View style={s.avatar}><Text style={s.avatarText}>{it.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={s.rowTitle} numberOfLines={1}>{it.name}</Text>
            {it.detail ? <Text style={s.rowDetail} numberOfLines={1}>{it.detail}</Text> : null}
          </View>
          {it.status ? <View style={[s.presence, { backgroundColor: PRESENCE[it.status]() }]} /> : null}
        </View>
      ))}
      <More n={rest} />
    </View>
  );
}

function StepsGuide({ steps }: { steps: N<"steps_guide">["steps"] }) {
  return (
    <View>
      {steps.map((st, i) => (
        <View key={i} style={s.step}>
          <View style={s.mark}><Text style={s.markText}>{i + 1}</Text></View>
          <View style={{ flex: 1, gap: space(1) }}>
            <Text style={s.rowTitle}>{st.title}</Text>
            {st.detail ? <Text style={s.rowDetail}>{st.detail}</Text> : null}
            {st.image ? <ImageNode src={st.image} alt={st.title} /> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const STEP_LABEL: Record<UiStepStatus, "pending" | "running" | "done" | "failed" | "skipped"> = { pending: "pending", running: "running", done: "done", failed: "failed", skipped: "skipped" };

/** Steps with statuses, drawn like the plan card: "N of M done", a thin progress bar, numbered marks that tick. */
function Progress({ steps }: { steps: Extract<UiNode, { type: "progress" }>["steps"] }) {
  const { compact } = useCard();
  const counted = steps.filter((x) => x.status !== "skipped");
  const done = counted.filter((x) => x.status === "done").length;
  const pct = counted.length ? (done / counted.length) * 100 : 0;
  // Collapsed: keep the running step in view.
  const run = steps.findIndex((x) => x.status === "running");
  let { shown, rest } = clampItems(steps, compact);
  if (rest && run >= shown.length) { const from = Math.min(run - 1, steps.length - shown.length); shown = steps.slice(from, from + shown.length); rest = steps.length - shown.length; }
  return (
    <View>
      <View style={s.progHead}>
        <Text style={s.progCount} accessibilityLiveRegion="polite">{lt("stepsDone", { done, total: counted.length })}</Text>
      </View>
      <View style={s.bar}><View style={[s.fill, { width: `${pct}%` }]} /></View>
      {shown.map((st, i) => {
        const n = steps.indexOf(st) + 1;
        const mark = st.status === "done" ? <CheckMark size={12} color={colors.successText} stroke={2.8} />
          : st.status === "failed" ? <Glyph name="x" size={12} color={colors.dangerText} stroke={2.4} />
          : st.status === "running" ? <Spinner size={12} />
          : st.status === "skipped" ? <Text style={s.markText}>–</Text>
          : <Text style={s.markText}>{n}</Text>;
        return (
          <View key={st.id ?? i} style={[s.step, st.status === "skipped" && { opacity: 0.55 }]} accessible accessibilityLabel={speak(st.label, lt(STEP_LABEL[st.status]), st.detail)}
            accessibilityState={{ busy: st.status === "running" }}>
            <View style={[s.mark, st.status === "done" && { backgroundColor: colors.successSoft }, st.status === "failed" && { backgroundColor: colors.dangerSoft }]}>{mark}</View>
            <View style={{ flex: 1 }}>
              <Text style={[s.stepText, st.status === "running" && { color: colors.text, fontWeight: weight.medium }, st.status === "failed" && { color: colors.dangerText }]}>{st.label}</Text>
              {st.detail ? <Text style={s.rowDetail}>{st.detail}</Text> : null}
            </View>
          </View>
        );
      })}
      <More n={rest} />
    </View>
  );
}

function Timeline({ items }: { items: Extract<UiNode, { type: "timeline" }>["items"] }) {
  const { compact } = useCard();
  const { shown, rest } = clampItems(items, compact);
  return (
    <View>
      {shown.map((it, i) => (
        <View key={i} style={s.tl} accessible accessibilityLabel={speak(it.time, it.title, it.detail)}>
          <Text style={s.tlTime} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{it.time}</Text>
          <View style={s.tlRail}>
            <View style={s.tlDot} />
            {i < shown.length - 1 ? <View style={s.tlLine} /> : null}
          </View>
          <View style={{ flex: 1, paddingBottom: space(2) }}>
            <Text style={s.rowTitle}>{it.title}</Text>
            {it.detail ? <Text style={s.rowDetail}>{it.detail}</Text> : null}
          </View>
        </View>
      ))}
      <More n={rest} />
    </View>
  );
}

// ── Inputs ────────────────────────────────────────────────────────────────────
function Choice({ n }: { n: Extract<UiNode, { type: "choice" }> }) {
  const { values, setValue, locked, actions, act } = useCard();
  const v = values[n.id];
  const picked = new Set(Array.isArray(v) ? v.map(String) : v !== undefined ? [String(v)] : []);
  const action = n.action ? actions.get(n.action) : undefined;
  const pick = (id: string) => {
    if (locked) return;
    if (n.multi) {
      const next = new Set(picked);
      if (next.has(id)) next.delete(id); else next.add(id);
      setValue(n.id, n.options.map((o) => o.id).filter((x) => next.has(x)));
      return;
    }
    setValue(n.id, id);
    if (action) act(action, { [n.id]: id });
  };
  return (
    <View>
      {n.label ? <Text style={ui.label}>{n.label}</Text> : null}
      {segmentedFor(n) ? (
        <View pointerEvents={locked ? "none" : "auto"} style={locked && { opacity: 0.6 }}>
          <Segmented value={(typeof v === "string" ? v : null) as string | null} options={n.options.map((o) => ({ value: o.id, label: o.label }))} onChange={pick} testID={`live-choice-${n.id}`} />
        </View>
      ) : (
        <View style={s.group} accessibilityRole={n.multi ? undefined : "radiogroup"}>
          {n.options.map((o, i) => {
            const on = picked.has(o.id);
            return (
              <Pressable key={o.id} onPress={() => { tap(); pick(o.id); }} disabled={locked}
                style={({ pressed }) => [s.opt, i > 0 && s.sep, pressed && { backgroundColor: colors.hover }]}
                accessibilityRole={n.multi ? "checkbox" : "radio"} accessibilityLabel={speak(o.label, o.detail)} accessibilityState={{ checked: on, selected: on, disabled: locked }}
                testID={`live-choice-${n.id}-${o.id}`}>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowTitle}>{o.label}</Text>
                  {o.detail ? <Text style={s.rowDetail}>{o.detail}</Text> : null}
                </View>
                {n.multi ? <View style={[s.box, on && s.boxOn]}>{on ? <CheckMark size={14} color={colors.fillFg} stroke={3} /> : null}</View>
                  : on ? <CheckMark size={18} color={colors.text} /> : null}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** 2-3 options stacked on phone, the recommended one marked; a tap picks it and goes back to the agent. */
function Compare({ n }: { n: Extract<UiNode, { type: "compare" }> }) {
  const { values, setValue, locked, actions, act, pressed } = useCard();
  const action = actions.get(n.action);
  const v = values[n.id];
  const pick = (o: UiCompareOption) => {
    if (locked || !action) return;
    tap();
    setValue(n.id, o.id);
    act(action, { [n.id]: o.id });
  };
  return (
    <View style={{ gap: space(2) }} accessibilityRole="radiogroup">
      {n.options.map((o) => {
        const on = v === o.id;
        return (
          <Pressable key={o.id} onPress={() => pick(o)} disabled={locked || !action}
            style={({ pressed: p }) => [s.cmp, on && s.cmpOn, p && { opacity: 0.85, transform: [{ scale: 0.99 }] }]}
            accessibilityRole="radio" accessibilityState={{ checked: on, selected: on, disabled: locked, busy: on && pressed === n.action }}
            accessibilityLabel={speak(o.title, o.recommended ? lt("recommended") : null, o.price, o.subtitle, ...(o.points ?? []))}
            accessibilityHint={action?.label} testID={`live-compare-${o.id}`}>
            <View style={s.cmpHead}>
              {o.image && safeUiUrl(o.image) && !o.image.startsWith("vixi-file:") ? <Image source={{ uri: o.image }} style={s.cmpImg} accessible={false} /> : null}
              <View style={{ flex: 1, minWidth: 0 }}>
                {o.recommended ? <View style={s.rec}><Pill label={lt("recommended")} icon="sparkles" /></View> : null}
                <Text style={s.cmpTitle}>{o.title}</Text>
                {o.subtitle ? <Text style={s.rowDetail}>{o.subtitle}</Text> : null}
              </View>
              {o.price ? <Text style={s.cmpPrice} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{o.price}</Text> : null}
              {on && pressed === n.action ? <Spinner size={14} /> : on ? <CheckMark size={18} color={colors.text} /> : null}
            </View>
            {o.points?.length ? (
              <View style={{ gap: space(1), marginTop: space(2) }}>
                {o.points.map((pt, i) => <View key={i} style={s.li}><View style={s.liDot} /><Text style={s.liText}>{pt}</Text></View>)}
              </View>
            ) : null}
            {o.url && safeUiUrl(o.url) && o.url.startsWith("https:") ? (
              <Pressable onPress={() => { tap(); void Linking.openURL(o.url!); }} hitSlop={hitSlopFor(24)} accessibilityRole="link" style={{ alignSelf: "flex-start", marginTop: space(2) }}>
                <Text style={s.linkText} numberOfLines={1}>{hostOf(o.url)}</Text>
              </Pressable>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

const PLACEHOLDER: Partial<Record<UiField["kind"], string>> = { date: "YYYY-MM-DD", time: "HH:MM", datetime: "YYYY-MM-DD HH:MM", rating: "1-5" };

function Form({ fields }: { fields: UiField[] }) {
  return <View style={{ gap: space(3) }}>{fields.map((f) => <FieldView key={f.id} f={f} />)}</View>;
}

function FieldView({ f }: { f: UiField }) {
  const { values, setValue, locked, errors, spec } = useCard();
  const [sheet, setSheet] = useState(false);
  const v = values[f.id];
  const err = errors[f.id] ? errorText(errors[f.id]!, spec, f.id) : null;
  const label = f.required ? `${f.label} *` : f.label;
  const foot = (
    <>
      {err ? (
        <View style={s.err} accessibilityLiveRegion="polite"><Glyph name="x" size={12} color={colors.dangerText} stroke={2.4} /><Text style={s.errText}>{err}</Text></View>
      ) : f.help ? <Text style={s.help}>{f.help}</Text> : null}
    </>
  );
  if (f.kind === "toggle") {
    return (
      <View>
        <View style={s.toggleRow}>
          <Text style={[s.rowTitle, { flex: 1 }]} accessible={false}>{f.label}</Text>
          <Toggle value={v === true} onValueChange={(x) => { tap(); setValue(f.id, x); }} label={f.label} hint={f.help} disabled={locked} testID={`live-field-${f.id}`} />
        </View>
        {foot}
      </View>
    );
  }
  if (f.kind === "multiselect") return <Choice n={{ type: "choice", id: f.id, label, multi: true, options: f.options ?? [] }} />;
  if (f.kind === "select" || f.kind === "segmented") {
    const opts = f.options ?? [];
    const cur = opts.find((o) => o.id === v);
    return (
      <View>
        <Text style={ui.label} accessible={false}>{label}</Text>
        {opts.length <= 3 && opts.every((o) => o.label.length <= 16) ? (
          <View pointerEvents={locked ? "none" : "auto"} style={locked && { opacity: 0.6 }} accessibilityLabel={f.label}>
            <Segmented value={(cur?.id ?? null) as string | null} options={opts.map((o) => ({ value: o.id, label: o.label }))} onChange={(x) => setValue(f.id, x)} testID={`live-field-${f.id}`} />
          </View>
        ) : (
          <>
            <Press onPress={() => setSheet(true)} disabled={locked} scale={0.99} style={[ui.input, s.select, err && s.inputErr]} accessibilityLabel={speak(f.label, cur?.label ?? lt("choose"), err)} testID={`live-field-${f.id}`}>
              <View style={s.selectInner}>
                <Text style={[s.inputText, !cur && { color: colors.placeholder }]} numberOfLines={1}>{cur?.label ?? lt("choose")}</Text>
                <View style={{ transform: [{ rotate: "90deg" }] }}><Glyph name="chevron" size={12} color={colors.textDim} stroke={2.2} /></View>
              </View>
            </Press>
            <Sheet open={sheet} onClose={() => setSheet(false)} title={f.label} testID={`live-field-${f.id}-sheet`}>
              {opts.map((o) => <SheetOption key={o.id} label={o.label} selected={o.id === v} onPress={() => { setValue(f.id, o.id); setSheet(false); }} testID={`live-field-${f.id}-${o.id}`} />)}
              <View style={{ height: space(3) }} />
            </Sheet>
          </>
        )}
        {foot}
      </View>
    );
  }
  const long = f.kind === "longtext";
  const text = v === undefined || v === null ? "" : String(v);
  return (
    // The system text field (label, focus ring, error / help line). Its own bottom margin is taken back: the form sets the gaps.
    <View style={{ marginBottom: -space(3) }}>
      <Field
        label={label}
        value={text}
        onChangeText={(x) => setValue(f.id, x)}
        editable={!locked}
        placeholder={f.placeholder ?? PLACEHOLDER[f.kind]}
        multiline={long}
        maxLength={f.maxLength}
        keyboardType={f.kind === "number" || f.kind === "slider" || f.kind === "stepper" || f.kind === "rating" ? "decimal-pad" : f.kind === "date" || f.kind === "time" || f.kind === "datetime" ? "numbers-and-punctuation" : "default"}
        autoCapitalize={f.kind === "text" || long ? "sentences" : "none"}
        autoCorrect={f.kind === "text" || long}
        accessibilityLabel={f.label}
        accessibilityHint={err ?? f.help}
        accessibilityState={{ disabled: locked }}
        allowFontScaling
        error={err}
        help={f.help}
        style={locked ? { opacity: 0.6 } : undefined}
        testID={`live-field-${f.id}`}
      />
    </View>
  );
}

const hair = StyleSheet.hairlineWidth;
const s = themed(() => StyleSheet.create({
  section: { gap: space(2) },
  sectionTitle: { fontSize: size.label, lineHeight: 18, fontWeight: weight.semibold, color: colors.textDim, fontFamily: font.text },
  divider: { height: hair, backgroundColor: colors.border },
  more: { marginTop: space(1), fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  sep: { borderTopWidth: hair, borderTopColor: colors.border },
  // Rows: 44 high, a 24 px tile, 14 / 500 title, 13 muted detail.
  row: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg, paddingVertical: 6 },
  rowTitle: { fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, letterSpacing: -0.1 },
  rowDetail: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: 1 },
  rowValue: { fontSize: size.ui, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"], maxWidth: "45%" },
  kv: { flexDirection: "row", alignItems: "flex-start", gap: space(3), paddingVertical: space(2) },
  kvKey: { width: "36%", fontSize: size.label, lineHeight: 20, color: colors.textDim, fontFamily: font.text },
  kvVal: { flex: 1, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text, textAlign: "right" },
  li: { flexDirection: "row", alignItems: "flex-start", gap: space(2) },
  liDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: colors.placeholder, marginTop: 8 },
  liNum: { minWidth: 16, fontSize: size.ui, lineHeight: 20, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  liText: { flex: 1, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  // Table: radius-12 hairline frame, muted header on surface-2, hairlines between rows only.
  table: { borderRadius: radius.field, borderWidth: borderW, borderColor: colors.hairline, overflow: "hidden" },
  tr: { flexDirection: "row" },
  th: { backgroundColor: colors.surface2 },
  thText: { fontWeight: weight.semibold, color: colors.textDim, fontSize: size.label },
  td: { flex: 1, paddingHorizontal: space(3), paddingVertical: 10, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  tdWide: { width: 152, paddingHorizontal: space(3), paddingVertical: 10, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  open: { alignSelf: "stretch" },
  openInner: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg, paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md, backgroundColor: colors.hover },
  openText: { flex: 1, fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  img: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.field, backgroundColor: colors.hover },
  progHead: { flexDirection: "row", justifyContent: "flex-end" },
  progCount: { color: colors.textDim, fontFamily: font.text, fontSize: size.caption, lineHeight: 16, fontVariant: ["tabular-nums"] },
  bar: { height: 4, marginTop: space(2), marginBottom: space(2), borderRadius: radius.full, backgroundColor: colors.hover, overflow: "hidden" },
  fill: { height: 4, borderRadius: radius.full, backgroundColor: colors.accent },
  step: { flexDirection: "row", alignItems: "flex-start", gap: space(3), paddingVertical: space(2) },
  mark: { width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: colors.hover },
  markText: { fontSize: size.caption, fontWeight: weight.medium, color: colors.textDim, fontFamily: font.text },
  stepText: { color: colors.textDim, fontFamily: font.text, fontSize: size.ui, lineHeight: 20 },
  tl: { flexDirection: "row", gap: space(3) },
  tlTime: { width: 64, fontSize: size.label, lineHeight: 20, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  tlRail: { width: 8, alignItems: "center" },
  tlDot: { width: 8, height: 8, borderRadius: 4, marginTop: 6, backgroundColor: colors.borderStrong },
  tlLine: { flex: 1, width: borderW, backgroundColor: colors.border, marginTop: 2 },
  // Choice rows: a hairline group, 44 px rows, a drawn check on the picked one.
  group: { borderRadius: radius.field, borderWidth: borderW, borderColor: colors.hairline, overflow: "hidden" },
  opt: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg, paddingHorizontal: space(3), paddingVertical: space(2) },
  box: { width: 20, height: 20, borderRadius: radius.xs, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: colors.fill, borderColor: colors.fill },
  // Compare options: the picked one sits on the soft fill with a check (never a coloured border).
  cmp: { padding: space(3), borderRadius: radius.field, borderWidth: borderW, borderColor: colors.hairline },
  cmpOn: { backgroundColor: colors.hover, borderColor: colors.borderStrong },
  cmpHead: { flexDirection: "row", alignItems: "flex-start", gap: space(3) },
  cmpImg: { width: 44, height: 44, borderRadius: radius.sm, backgroundColor: colors.hover },
  cmpTitle: { fontSize: size.read, lineHeight: 20, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text, letterSpacing: -0.1 },
  cmpPrice: { fontSize: size.ui, lineHeight: 20, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  rec: { marginBottom: space(1) },
  linkText: { fontSize: size.label, lineHeight: 18, color: colors.accent, textDecorationLine: "underline", fontFamily: font.text },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg },
  inputText: { flex: 1, fontSize: size.input, lineHeight: 22, color: colors.text, fontFamily: font.text },
  inputErr: { borderColor: colors.danger },
  select: { justifyContent: "center" },
  selectInner: { flexDirection: "row", alignItems: "center", gap: space(2) },
  help: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: 6 },
  err: { flexDirection: "row", alignItems: "center", gap: space(1), marginTop: 6 },
  statWrap: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  stat: { flexGrow: 1, flexBasis: "45%", padding: space(3), borderRadius: radius.field, backgroundColor: colors.hover, gap: 2 },
  statLabel: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  statValue: { fontSize: 22, lineHeight: 28, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"], letterSpacing: -0.3 },
  statDelta: { fontSize: size.label, lineHeight: 18, fontWeight: weight.medium, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  meterHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3) },
  priceAmt: { fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  priceTotal: { fontSize: size.read, lineHeight: 22, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  gridItem: { flexGrow: 1, flexBasis: "45%", padding: space(3), borderRadius: radius.field, borderWidth: borderW, borderColor: colors.hairline, gap: space(1) },
  callout: { padding: space(3), borderRadius: radius.field, gap: space(1) },
  quote: { borderLeftWidth: 2, borderLeftColor: colors.borderStrong, paddingLeft: space(3), gap: space(1) },
  quoteText: { fontSize: size.ui, lineHeight: 22, color: colors.text, fontFamily: font.text, fontStyle: "italic" },
  code: { borderRadius: radius.field, backgroundColor: colors.codeBg, overflow: "hidden" },
  codeHead: { paddingHorizontal: space(3), paddingTop: space(2), fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
  codeText: { fontFamily: font.mono, fontSize: size.label, lineHeight: 18, color: colors.text },
  galItem: { width: 200, gap: space(1) },
  galImg: { width: 200, height: 140, borderRadius: radius.field, backgroundColor: colors.hover },
  avatar: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.hover },
  avatarText: { fontSize: size.caption, fontWeight: weight.semibold, color: colors.textDim, fontFamily: font.text },
  presence: { width: 8, height: 8, borderRadius: 4 },
  errText: { fontSize: size.label, lineHeight: 18, color: colors.dangerText, fontFamily: font.text },
}));
