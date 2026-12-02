// `diff` on phone: a compact file row in the card ("auth.ts · 1 of 2 resolved"); tapping it opens the file in the app's
// bottom sheet as a unified view. Each conflict shows both sides tinted by branch, then Keep mine / Keep theirs /
// Keep both / Edit (an inline editor). Once picked, the resolved lines show tinted by where they came from. Picks are
// local values (values[diffId][hunkId]) until a card action sends them.
import type { UiHunk, UiNode } from "@hermes/protocol";
import { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { borderW, colors, font, height, radius, size, space, themed, weight } from "@/theme";
import { Glyph, GlyphTile, tint } from "../../Glyph";
import { Button, CHROME_MAX_SCALE, CheckMark, hitSlopFor, Press, Sheet, speak, tap, styles as ui } from "../../ui";
import { diffProgress, editSeed, hunkPick, resolvedLines, withHunk, type DiffLine, type HunkPick, type LineOrigin } from "./logic";
import { branchColor, useCard } from "./scope";
import { lt } from "./strings";

type DiffNode = Extract<UiNode, { type: "diff" }>;

/** Ours is lane 0 and theirs lane 1 in the commit graph too, so a colour means the same branch everywhere. */
export const originColor = (o: LineOrigin) => (o === "ours" ? branchColor(0) : o === "theirs" ? branchColor(1) : o === "edit" ? branchColor(2) : colors.borderStrong);

export function DiffRow({ n }: { n: DiffNode }) {
  const { values } = useCard();
  const [open, setOpen] = useState(false);
  const p = diffProgress(n, values);
  const all = p.done === p.total;
  const value = all ? lt("resolved") : lt("resolvedOf", { done: p.done, total: p.total });
  return (
    <>
      <Press onPress={() => setOpen(true)} accessibilityLabel={speak(n.file, value)} accessibilityHint={lt("opens")} testID={`live-diff-${n.id}`}>
        <View style={s.row}>
          <GlyphTile name="pen" size={24} color={colors.textDim} />
          <Text style={s.file} numberOfLines={1}>{n.file}</Text>
          <Text style={s.value} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{value}</Text>
          {all ? <CheckMark size={16} color={colors.successText} /> : null}
          <Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} />
        </View>
      </Press>
      <Sheet open={open} onClose={() => setOpen(false)} title={n.file} maxHeight="92%" testID={`live-diff-${n.id}-sheet`}
        footer={<Button title={lt("done")} onPress={() => setOpen(false)} testID="live-diff-done" />}>
        <DiffBody n={n} />
      </Sheet>
    </>
  );
}

function DiffBody({ n }: { n: DiffNode }) {
  const { values } = useCard();
  const ours = n.ours_label ?? lt("mine");
  const theirs = n.theirs_label ?? lt("theirs");
  const p = diffProgress(n, values);
  return (
    <View style={{ gap: space(4), paddingBottom: space(2) }}>
      <View style={s.legend}>
        <Legend color={originColor("ours")} label={ours} />
        <Legend color={originColor("theirs")} label={theirs} />
        <Text style={[s.value, { marginLeft: "auto" }]} accessibilityLiveRegion="polite">{lt("resolvedOf", { done: p.done, total: p.total })}</Text>
      </View>
      {n.hunks.map((h, i) => <Hunk key={h.id} n={n} h={h} index={i} ours={ours} theirs={theirs} />)}
    </View>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <View style={s.legendItem}>
      <View style={[s.legendDot, { backgroundColor: color }]} />
      <Text style={s.legendText} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text>
    </View>
  );
}

function Hunk({ n, h, index, ours, theirs }: { n: DiffNode; h: UiHunk; index: number; ours: string; theirs: string }) {
  const { values, setValue, locked } = useCard();
  const pick = hunkPick(values, n.id, h);
  const [reopen, setReopen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const canEdit = !locked && !n.resolved;
  const choose = (p: HunkPick) => {
    tap();
    setValue(n.id, withHunk(values, n.id, h.id, p)[n.id]);
    setReopen(false);
    setEditing(false);
  };
  const startEdit = () => { tap(); setDraft(editSeed(h, pick)); setEditing(true); };
  const showSides = !pick || reopen;
  const where = `${index + 1}`;
  return (
    <View style={s.hunk} testID={`live-hunk-${h.id}`}>
      <Context lines={h.before} />
      {editing ? (
        <View style={{ gap: space(2) }}>
          <TextInput value={draft} onChangeText={setDraft} multiline autoFocus autoCapitalize="none" autoCorrect={false} spellCheck={false}
            style={s.editor} accessibilityLabel={`${lt("edit")} ${where}`} selectionColor={colors.accent} testID={`live-hunk-${h.id}-editor`} />
          <View style={s.pickRow}>
            <SmallBtn label={lt("cancel")} onPress={() => { tap(); setEditing(false); }} />
            <SmallBtn label={lt("save")} strong onPress={() => choose({ choice: "edit", lines: draft.replace(/\n$/, "").split("\n") })} testID={`live-hunk-${h.id}-save`} />
          </View>
        </View>
      ) : showSides ? (
        <>
          <Side label={ours} lines={h.ours} origin="ours" />
          <Side label={theirs} lines={h.theirs} origin="theirs" />
          {canEdit ? (
            <View style={s.pickRow}>
              <SmallBtn label={lt("keepMine")} onPress={() => choose("ours")} a11y={`${lt("keepMine")}, ${where}`} testID={`live-hunk-${h.id}-ours`} />
              <SmallBtn label={lt("keepTheirs")} onPress={() => choose("theirs")} a11y={`${lt("keepTheirs")}, ${where}`} testID={`live-hunk-${h.id}-theirs`} />
              <SmallBtn label={lt("keepBoth")} onPress={() => choose("both")} a11y={`${lt("keepBoth")}, ${where}`} testID={`live-hunk-${h.id}-both`} />
              <SmallBtn label={lt("edit")} onPress={startEdit} a11y={`${lt("edit")}, ${where}`} testID={`live-hunk-${h.id}-edit`} />
            </View>
          ) : null}
        </>
      ) : (
        <View style={{ gap: space(2) }}>
          <Lines lines={resolvedLines(h, pick!)} label={lt("resolved")} />
          {canEdit ? (
            <View style={s.pickRow}>
              <Pressable onPress={() => { tap(); setReopen(true); }} hitSlop={hitSlopFor(28)} accessibilityRole="button" accessibilityLabel={`${lt("change")}, ${where}`}><Text style={s.link}>{lt("change")}</Text></Pressable>
              <Pressable onPress={startEdit} hitSlop={hitSlopFor(28)} accessibilityRole="button" accessibilityLabel={`${lt("edit")}, ${where}`}><Text style={s.link}>{lt("edit")}</Text></Pressable>
            </View>
          ) : null}
        </View>
      )}
      <Context lines={h.after} />
    </View>
  );
}

function Context({ lines }: { lines?: string[] }) {
  if (!lines?.length) return null;
  return <View>{lines.map((l, i) => <Text key={i} style={[s.code, s.ctx]} selectable>{l || " "}</Text>)}</View>;
}

function Side({ label, lines, origin }: { label: string; lines: string[]; origin: LineOrigin }) {
  return (
    <View style={{ gap: space(1) }}>
      <View style={s.legendItem}><View style={[s.legendDot, { backgroundColor: originColor(origin) }]} /><Text style={s.sideLabel} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text></View>
      <Lines lines={lines.map((text) => ({ text, origin }))} label={label} />
    </View>
  );
}

/** Code lines with a coloured edge and tint per origin. */
function Lines({ lines, label }: { lines: DiffLine[]; label: string }) {
  return (
    <View style={s.lines} accessible accessibilityLabel={`${label}: ${lines.map((l) => l.text).join("\n")}`}>
      {lines.length ? lines.map((l, i) => (
        <View key={i} style={[s.line, { backgroundColor: tint(originColor(l.origin), 0.12), borderLeftColor: originColor(l.origin) }]}>
          <Text style={s.code} selectable>{l.text || " "}</Text>
        </View>
      )) : <View style={[s.line, { borderLeftColor: colors.borderStrong }]}><Text style={[s.code, s.ctx]}>∅</Text></View>}
    </View>
  );
}

function SmallBtn({ label, onPress, strong, a11y, testID }: { label: string; onPress: () => void; strong?: boolean; a11y?: string; testID?: string }) {
  return (
    // The Button look (size sm); drawn here because the spoken label names the conflict ("Keep mine, 2").
    <Press onPress={onPress} haptic={false} accessibilityLabel={a11y ?? label} testID={testID} hitSlop={hitSlopFor(height.chip)} style={[ui.btn, ui.btnSm, { backgroundColor: strong ? colors.fill : colors.hover }]}>
      <Text style={[ui.btnText, { fontSize: size.label, color: strong ? colors.fillFg : colors.text }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{label}</Text>
    </Press>
  );
}

const s = themed(() => StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg, paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md, backgroundColor: colors.hover },
  file: { flex: 1, fontSize: size.label, fontWeight: weight.medium, color: colors.text, fontFamily: font.mono },
  value: { fontSize: size.label, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  legend: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space(3) },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "60%" },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: size.label, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  hunk: { gap: space(2), padding: space(3), borderRadius: radius.field, backgroundColor: colors.codeBg, borderWidth: borderW, borderColor: colors.hairline },
  sideLabel: { fontSize: size.caption, lineHeight: 16, fontWeight: weight.semibold, color: colors.textDim, fontFamily: font.text },
  lines: { borderRadius: radius.xs, overflow: "hidden" },
  line: { borderLeftWidth: 3, paddingHorizontal: space(2), paddingVertical: 1 },
  code: { fontFamily: font.mono, fontSize: size.label, lineHeight: 20, color: colors.text },
  ctx: { color: colors.textDim, paddingLeft: 11 },
  pickRow: { flexDirection: "row", flexWrap: "wrap", gap: space(2), alignItems: "center" },
  link: { fontSize: size.label, lineHeight: 18, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, paddingVertical: space(1), paddingRight: space(3) },
  // The field look, focused (it opens with the keyboard up).
  editor: { minHeight: 96, padding: space(3), borderRadius: radius.field, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.accent, fontFamily: font.mono, fontSize: size.label, lineHeight: 20, color: colors.text, textAlignVertical: "top", ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null) },
}));
