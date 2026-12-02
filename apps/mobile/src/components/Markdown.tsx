// Native markdown renderer for answers. `marked`'s lexer only; completed blocks are memoized so while streaming only
// the tail block re-renders, and new blocks fade in. LaTeX and footnotes are pulled out first (lib/mdprep) and
// typeset by MathJax as SVG (lib/mathjax; Unicode math from lib/math when it can't) in a math chip / block. Code blocks: language label, copy, wrap, scroll.
// The look mirrors the web's `.prose-hermes` (packages/ui/src/styles/globals.css) on the phone scales: 16 / 24 reading text,
// 20 / 16 / 15 headings, code and tables as radius-12 hairline cards.
// tavix-* study links: a live card follows the top-level block that first mentions the object (lib/mdprep cardOwners);
// the link itself stays a tappable inline link.
import { Ionicons } from "@expo/vector-icons";
import { HERMES_FILE_SCHEME, hermesFileId } from "@hermes/client";
import { isTavixHref, parseEduLink } from "@hermes/client/edu";
import { useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { Lexer, type Token, type Tokens } from "marked";
import { createContext, memo, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Image, Linking, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Animated, { FadeIn } from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { isSafeDataImage, MEDIA_SCHEME, mediaPathOf, replySource } from "@/lib/files";
import { latexRuns } from "@/lib/math";
import { mediaOf, type MdMedia } from "@/lib/mdMedia";
import { texToSvg } from "@/lib/mathjax";
import { calloutOf, cardOwners, type EduCardRef, INLINE_TOKEN_RE, listMarkerWidth, MATH_LANG, prepareMarkdown, type CalloutKind } from "@/lib/mdprep";
import { eduRoute } from "@/lib/learn/links";
import { motion, REDUCED_MOTION } from "@/lib/motion";
import { DURATION } from "@/lib/motion";
import { borderW, colors, font, height, radius, size as fs, space, themed, weight } from "@/theme";
import { FileCard, FileChip, FileImage, openStored } from "./chat/FileCard";
import { MediaFileCard, openMediaPath } from "./Files";
import { EduLinkCard } from "./learn/EduCards";
import { GraphBlock } from "./learn/Graph";
import { CheckMark, hitSlopFor, IconButton, Press, type IconName } from "./ui";
import { keepCodeTogether } from "./chat/inlineCode";

export type MdSize = "sm" | "md" | "lg" | "xl";
interface Ctx { math: string[]; size: MdSize; streaming: boolean; tight: boolean; center: boolean; inList?: boolean; /** inside a blockquote: muted text */ quote?: boolean; onEduLink?: (kind: string, id: string) => void }
const sizeStyle = (ctx: Ctx) => [ctx.size === "sm" ? s.pSm : ctx.size === "lg" ? s.pLg : ctx.size === "xl" ? s.pXl : null, ctx.inList ? s.pInList : null, ctx.quote ? s.pQuote : null, ctx.tight ? { marginBottom: 0 } : null, ctx.center ? s.center : null];
const fenceClosed = (raw: string) => /\n[ \t]*(`{3,}|~{3,})[ \t]*\n*$/.test(raw);

const decode = (x: string) => x.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Text with math / footnote placeholders swapped for chips. */
function withTokens(text: string, ctx: Ctx, k: string): ReactNode {
  if (!/[]/.test(text)) return decode(text);
  const out: ReactNode[] = [];
  let last = 0, i = 0;
  for (const m of text.matchAll(INLINE_TOKEN_RE)) {
    if (m.index! > last) out.push(decode(text.slice(last, m.index)));
    if (m[1] !== undefined) out.push(<MathText key={`${k}m${i++}`} tex={ctx.math[Number(m[1])] ?? ""} style={s.mathInline} />);
    else out.push(<Text key={`${k}f${i++}`} style={s.fnref}>{` ${Number(m[2]) + 1}`}</Text>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(decode(text.slice(last)));
  return out;
}

const openLink = (href: string) => { if (/^https?:|^mailto:|^tel:/.test(href)) void Linking.openURL(href); };

/** No-break space: pads an inline-code tile without giving the line a place to break inside the tile. */
const CODE_PAD = "\u00A0";

function inline(tokens: Token[] | undefined, ctx: Ctx, key = "i"): ReactNode[] {
  if (!tokens) return [];
  return tokens.map((t, i) => {
    const k = `${key}.${i}`;
    switch (t.type) {
      case "strong": return <Text key={k} style={s.strong}>{inline((t as Tokens.Strong).tokens, ctx, k)}</Text>;
      case "em": return <Text key={k} style={s.em}>{inline((t as Tokens.Em).tokens, ctx, k)}</Text>;
      case "del": return <Text key={k} style={s.del}>{inline((t as Tokens.Del).tokens, ctx, k)}</Text>;
      // S3: the tile's side padding is a no-break space in the text face (not a plain space in mono), so a line never ends
      // on an empty highlighted box and the highlight hugs the code: the words around it keep their own spaces. A short
      // span also never splits at a "/" or "-" inside it (keepCodeTogether).
      case "codespan": return <Text key={k} style={s.codespan}><Text style={s.codespanPad}>{CODE_PAD}</Text>{keepCodeTogether(decode((t as Tokens.Codespan).text))}<Text style={s.codespanPad}>{CODE_PAD}</Text></Text>;
      case "br": return <Text key={k}>{"\n"}</Text>;
      case "link": {
        const l = t as Tokens.Link;
        // A study link in a sentence: a real in-app link (its card follows the block). A stored file / media link that
        // was not lifted out as a card (table cell, heading, streaming): still a tap target. Unknown tavix-* kinds stay
        // plain text, never a dead link.
        const edu = parseEduLink(l.href);
        if (edu) return <Text key={k} style={s.link} onPress={() => ctx.onEduLink?.(edu.kind, edu.id)} accessibilityRole="link" testID="md-edu-link">{inline(l.tokens, ctx, k)}</Text>;
        const fid = hermesFileId(l.href), mpath = mediaPathOf(l.href);
        if (fid) return <Text key={k} style={s.fileLink} onPress={() => void openStored(fid, l.text || "File")} accessibilityRole="link">{inline(l.tokens, ctx, k)}</Text>;
        if (mpath) return <Text key={k} style={s.fileLink} onPress={() => openMediaPath(mpath)} accessibilityRole="link">{inline(l.tokens, ctx, k)}</Text>;
        if (l.href.startsWith(HERMES_FILE_SCHEME) || l.href.startsWith(MEDIA_SCHEME) || isTavixHref(l.href)) return <Text key={k}>{inline(l.tokens, ctx, k)}</Text>;
        return <Text key={k} style={s.link} onPress={() => openLink(l.href)} accessibilityRole="link">{inline(l.tokens, ctx, k)}</Text>;
      }
      case "image": {
        const im = t as Tokens.Image;
        return <Text key={k} style={s.link}>{im.text || "image"}</Text>;
      }
      case "escape": return <Text key={k}>{(t as Tokens.Escape).text}</Text>;
      case "text": {
        const tt = t as Tokens.Text;
        return tt.tokens ? <Text key={k}>{inline(tt.tokens, ctx, k)}</Text> : <Text key={k}>{withTokens(tt.text, ctx, k)}</Text>;
      }
      case "html": return <Text key={k}>{(t as Tokens.HTML).text.replace(/<[^>]+>/g, "")}</Text>;
      default: return <Text key={k}>{"raw" in t ? String((t as { raw: string }).raw) : ""}</Text>;
    }
  });
}

/**
 * The files / pictures a block links (study links count toward `onlyMedia`, so a paragraph of only study links renders
 * just its cards, but those cards come from cardOwners after the top-level block, not from here).
 */
function Media({ m, k, compact }: { m: MdMedia; k: string; compact?: boolean }) {
  return (
    <>
      {m.images.map((im, i) => (im.file ? <FileImage key={`${k}i${i}`} id={im.file} alt={im.alt} />
        : /^https:|^data:image\//.test(im.src) ? <Image key={`${k}i${i}`} source={{ uri: im.src }} style={s.image} resizeMode="cover" accessibilityLabel={im.alt} /> : null))}
      {m.files.map((f) => (compact ? <FileChip key={`${k}f${f.id}`} id={f.id} name={f.name} /> : <FileCard key={`${k}f${f.id}`} id={f.id} name={f.name} />))}
      {m.paths.map((path) => <MediaFileCard key={`${k}p${path}`} path={path} />)}
    </>
  );
}

/** A code block as a card: a quiet header (language, wrap, copy that draws a check for a moment), the code scrolling sideways. */
function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const copy = () => { void Clipboard.setStringAsync(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); };
  const body = <Text style={s.codeText} selectable>{code.replace(/\n$/, "")}</Text>;
  return (
    <View style={s.code} testID="md-code">
      <View style={s.codeHead}>
        <Text style={s.codeLang} numberOfLines={1}>{lang || "code"}</Text>
        <IconButton icon={wrap ? "reorder-four-outline" : "return-down-back-outline"} size={height.sm} onPress={() => setWrap((w) => !w)} label={wrap ? "Don't wrap lines" : "Wrap lines"} active={wrap} />
        <Press onPress={copy} hitSlop={hitSlopFor(height.sm)} accessibilityLabel={copied ? "Copied" : "Copy code"} style={s.codeBtn} testID="md-code-copy" scale={0.92}>
          {copied
            ? <Animated.View key="ok" entering={motion(FadeIn.duration(DURATION.fast))}><CheckMark size={16} color={colors.text} /></Animated.View>
            : <Animated.View key="copy" entering={motion(FadeIn.duration(DURATION.fast))}><Ionicons name="copy-outline" size={16} color={colors.textDim} /></Animated.View>}
        </Press>
      </View>
      {wrap ? <View style={s.codePad}>{body}</View> : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.codePad}>{body}</ScrollView>
      )}
    </View>
  );
}

/** A formula as Unicode text; scripts without a Unicode form are small raised / lowered runs. */
function MathText({ tex, style, display = false }: { tex: string; style: object; display?: boolean }) {
  const svg = useMemo(() => texToSvg(tex, { display, fontSize: display ? 20 : BODY, color: colors.text as string }), [tex, display]);
  const runs = useMemo(() => (svg ? [] : latexRuns(tex)), [tex, svg]);
  if (svg) {
    const art = <SvgXml xml={svg.xml} width={svg.width} height={svg.height} accessibilityLabel={tex} />;
    // Inline: an inline view in the text, lowered by MathJax's own depth so the baseline lines up.
    return display
      ? <View style={s.mathSvgDisplay}>{art}</View>
      : <View style={{ transform: [{ translateY: svg.descent * 0.6 }] }}>{art}</View>;
  }
  return (
    <Text style={style} accessibilityLabel={tex}>
      {runs.map((r, i) => (r.script ? <Text key={i} style={r.script === "sup" ? s.sup : s.sub}>{r.text}</Text> : r.text))}
    </Text>
  );
}

function MathBlock({ tex }: { tex: string }) {
  const lines = tex.split(/\\\\\s*\n?|\n(?=\s*[^\s])/).map((l) => l.trim()).filter(Boolean);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.mathBlock} contentContainerStyle={s.mathBlockIn} testID="md-math">
      <View>{texToSvg(tex, { display: true, fontSize: 20 }) ? <MathText tex={tex} style={s.mathDisplay} display /> : lines.map((l, i) => <MathText key={i} tex={l} style={s.mathDisplay} />)}</View>
    </ScrollView>
  );
}

/** Callouts are neutral cards; only the icon carries the kind's colour. Read at render so it follows the theme. */
const calloutLook = (kind: CalloutKind): { icon: IconName; color: string } => ({
  NOTE: { icon: "information-circle-outline" as IconName, color: colors.accentStrong },
  TIP: { icon: "bulb-outline" as IconName, color: colors.successText },
  IMPORTANT: { icon: "alert-circle-outline" as IconName, color: colors.accentStrong },
  WARNING: { icon: "warning-outline" as IconName, color: colors.warnText },
  CAUTION: { icon: "flame-outline" as IconName, color: colors.dangerText },
})[kind];

const cellText = (tokens: Token[] | undefined): string => (tokens ?? []).map((x) => ("tokens" in x && x.tokens ? cellText(x.tokens as Token[]) : "text" in x ? decode(String((x as { text: string }).text)) : "")).join("");

/**
 * A table: columns sized to their content (longest cell, clamped), a pure 1..n index column dropped, a horizontal scroll
 * with a fade on the edge that has more, and below 360pt wide each row stacks as a small card (header: value).
 */
function MdTable({ tb, k, ctx }: { tb: Tokens.Table; k: string; ctx: Ctx }) {
  const { width: screen } = useWindowDimensions();
  const [edge, setEdge] = useState({ x: 0, w: 0, c: 0 });
  const heads = tb.header.map((c) => cellText(c.tokens));
  const drop = heads.length > 1 && /^(#|no\.?|n°)?$/i.test(heads[0]!.trim()) && tb.rows.every((r, i) => cellText(r[0]?.tokens).trim() === String(i + 1));
  const cols = tb.header.map((_, i) => i).filter((i) => !(drop && i === 0));
  const align = (i: number) => (tb.align[i] === "right" ? "right" : tb.align[i] === "center" ? "center" : "left") as "left" | "right" | "center";
  if (screen < 360) {
    return (
      <View style={s.stack} testID="md-table">
        {tb.rows.map((r, ri) => (
          <View key={ri} style={[s.stackRow, ri === tb.rows.length - 1 && { borderBottomWidth: 0 }]}>
            {cols.map((i) => (
              <Text key={i} style={s.stackLine}><Text style={s.stackKey}>{heads[i] || "·"}  </Text>{inline(r[i]?.tokens, ctx, `${k}.${ri}.${i}`)}</Text>
            ))}
          </View>
        ))}
      </View>
    );
  }
  // ~7.6pt per character at 14pt, plus the cell padding (12 each side and some air); the header counts at its smaller, bolder size.
  const widths = cols.map((i) => {
    const longest = Math.max(heads[i]!.length * 7.8, ...tb.rows.map((r) => Math.min(cellText(r[i]?.tokens).length, 40) * 7.6));
    return Math.round(Math.min(240, Math.max(72, longest + 32)));
  });
  const more = edge.c > edge.w + 1 && edge.x + edge.w < edge.c - 1;
  return (
    <View style={{ marginBottom: space(3) }} testID="md-table">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} scrollEventThrottle={32}
        onScroll={(e) => setEdge((p) => ({ ...p, x: e.nativeEvent.contentOffset.x }))}
        onLayout={(e) => setEdge((p) => ({ ...p, w: e.nativeEvent.layout.width }))}
        onContentSizeChange={(w) => setEdge((p) => ({ ...p, c: w }))}>
        <View style={s.table}>
          <View style={[s.tr, s.trHead]}>
            {cols.map((i, n) => <Text key={i} style={[s.td, s.th, { width: widths[n], textAlign: align(i) }]}>{inline(tb.header[i]!.tokens, ctx, `${k}.h${i}`)}</Text>)}
          </View>
          {tb.rows.map((r, ri) => (
            <View key={ri} style={[s.tr, ri === tb.rows.length - 1 && { borderBottomWidth: 0 }]}>
              {cols.map((i, n) => <Text key={i} style={[s.td, { width: widths[n], textAlign: align(i) }]}>{inline(r[i]?.tokens, ctx, `${k}.${ri}.${i}`)}</Text>)}
            </View>
          ))}
        </View>
      </ScrollView>
      {more ? <LinearGradient pointerEvents="none" colors={[colors.paper + "00", colors.paper]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={s.tableFade} /> : null}
    </View>
  );
}

/** The streaming caret (the demos' `dm-caret`): a thin iris bar after the last word, blinking once a second. */
function Caret() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (REDUCED_MOTION) return;
    const t = setInterval(() => setOn((o) => !o), 500);
    return () => clearInterval(t);
  }, []);
  return <Text style={[s.caret, !on && { color: "transparent" }]} accessibilityElementsHidden importantForAccessibility="no">{"\u200A|"}</Text>;
}

/** A paragraph or tight list item: its text, with the files / pictures it links lifted out below (or alone when that is all it holds). */
function inlineBlock(tokens: Token[], k: string, ctx: Ctx, caret: boolean): ReactNode {
  const m = mediaOf(tokens);
  const lifted = m.files.length + m.images.length + m.paths.length > 0;
  if (m.onlyMedia) return lifted ? <View key={k}><Media m={m} k={k} compact={ctx.inList} /></View> : null;
  return (
    <View key={k}>
      <Text style={[s.p, sizeStyle(ctx)]}>{inline(tokens, ctx, k)}{caret ? <Caret /> : null}</Text>
      {lifted ? <Media m={m} k={k} compact={ctx.inList} /> : null}
    </View>
  );
}

function block(t: Token, k: string, ctx: Ctx, caret = false): ReactNode {
  switch (t.type) {
    case "heading": {
      const h = t as Tokens.Heading;
      return <Text key={k} style={[s.p, h.depth <= 1 ? s.h1 : h.depth === 2 ? s.h2 : s.h3, k === "0" && { marginTop: 0 }]} accessibilityRole="header">{inline(h.tokens, ctx, k)}</Text>;
    }
    case "paragraph": return inlineBlock((t as Tokens.Paragraph).tokens, k, ctx, caret);
    case "text": {
      const tt = t as Tokens.Text;
      return tt.tokens ? inlineBlock(tt.tokens, k, ctx, caret) : <Text key={k} style={[s.p, sizeStyle(ctx)]}>{withTokens(tt.text, ctx, k)}</Text>;
    }
    case "code": {
      const c = t as Tokens.Code;
      if (c.lang === MATH_LANG) return <MathBlock key={k} tex={c.text} />;
      const lang = (c.lang ?? "").trim().toLowerCase();
      if (lang === "graph" || lang === "chart") return <GraphBlock key={k} lang={lang} body={c.text} complete={!ctx.streaming || fenceClosed(c.raw)} />;
      return <CodeBlock key={k} code={c.text} lang={c.lang} />;
    }
    case "blockquote": {
      const bq = t as Tokens.Blockquote;
      const first = bq.tokens[0];
      const c = first && first.type === "paragraph" ? calloutOf((first as Tokens.Paragraph).text) : null;
      if (c) {
        const look = calloutLook(c.kind);
        const rest = [...(c.rest.trim() ? new Lexer({ gfm: true, breaks: true }).lex(c.rest) : []), ...bq.tokens.slice(1)];
        return (
          <View key={k} style={s.callout} testID={`md-callout-${c.kind.toLowerCase()}`}>
            <View style={s.calloutHead}>
              <Ionicons name={look.icon} size={16} color={look.color} />
              <Text style={s.calloutTitle}>{c.title}</Text>
            </View>
            {rest.map((x, i) => block(x, `${k}.${i}`, { ...ctx, size: "sm", tight: i === rest.length - 1 }))}
          </View>
        );
      }
      return <View key={k} style={s.quote}>{bq.tokens.map((x, i) => block(x, `${k}.${i}`, { ...ctx, quote: true, tight: ctx.tight || i === bq.tokens.length - 1 }))}</View>;
    }
    case "list": {
      const l = t as Tokens.List;
      const start = typeof l.start === "number" ? l.start : 1;
      const numW = l.ordered ? { width: undefined, minWidth: listMarkerWidth(start, l.items.length) } : null;
      return (
        <View key={k} style={{ marginBottom: ctx.tight || ctx.inList ? 0 : space(2) }}>
          {l.items.map((it, i) => (
            <View key={i} style={s.li}>
              {it.task ? (
                <View style={s.taskSlot}><View style={[s.taskBox, it.checked && s.taskBoxOn]}>{it.checked ? <CheckMark size={12} color={colors.fillFg} stroke={3} /> : null}</View></View>
              ) : <Text style={[s.bullet, l.ordered && s.num, numW]} numberOfLines={1}>{l.ordered ? `${start + i}.` : "•"}</Text>}
              <View style={{ flex: 1 }}>
                {it.tokens.filter((x) => x.type !== "checkbox").map((x, j) => {
                  const node = block(x, `${k}.${i}.${j}`, { ...ctx, inList: true });
                  return it.task && it.checked ? <View key={`${k}.${i}.${j}`} style={{ opacity: 0.6 }}>{node}</View> : node;
                })}
              </View>
            </View>
          ))}
        </View>
      );
    }
    case "hr": return <View key={k} style={s.hr} />;
    case "table": return <MdTable key={k} tb={t as Tokens.Table} k={k} ctx={ctx} />;
    case "space": return null;
    case "html": {
      const txt = (t as Tokens.HTML).text.replace(/<[^>]+>/g, "").trim();
      return txt ? <Text key={k} style={s.p}>{txt}</Text> : null;
    }
    default: return "raw" in t ? <Text key={k} style={s.p}>{String((t as { raw: string }).raw)}</Text> : null;
  }
}

const cardsKey = (c?: EduCardRef[]) => (c ?? []).map((x) => `${x.kind}:${x.id}:${x.label}`).join("|");

/**
 * One top-level block, memoized on its source so finished blocks don't re-render while the tail streams. `cards` are
 * the study cards this block owns (cardOwners): a skeleton while the reply streams, then the live card.
 */
const Block = memo(function Block({ t, k, ctx, fade, caret = false, cards }: { t: Token; k: string; ctx: Ctx; fade: boolean; caret?: boolean; cards?: EduCardRef[] }) {
  const node = block(t, k, ctx, caret);
  if (!node && !cards?.length) return null;
  // The wrapper is always the same element (switching it would remount); `entering` only runs on mount.
  return (
    <Animated.View entering={fade ? motion(FadeIn.duration(DURATION.slow)) : undefined}>
      {node}
      {cards?.map((e) => (ctx.streaming ? <View key={`${e.kind}:${e.id}`} style={s.cardSkeleton} /> : <EduLinkCard key={`${e.kind}:${e.id}`} kind={e.kind} id={e.id} label={e.label} />))}
    </Animated.View>
  );
}, (a, b) => a.t.raw === b.t.raw && a.ctx.size === b.ctx.size && a.ctx.streaming === b.ctx.streaming && a.ctx.tight === b.ctx.tight && a.ctx.center === b.ctx.center && a.caret === b.caret && cardsKey(a.cards) === cardsKey(b.cards));

export const Markdown = memo(function Markdown({ text, testID, streaming = false, caret = streaming, size = "md", tight = false, center = false }: { text: string; testID?: string; streaming?: boolean; /** show the streaming caret (defaults to `streaming`) */ caret?: boolean; size?: MdSize; tight?: boolean; center?: boolean }) {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const { tokens, ctx, footnotes, cards } = useMemo(() => {
    const src = replySource(text, streaming);
    const prep = prepareMarkdown(src);
    let toks: Token[];
    try { toks = new Lexer({ gfm: true, breaks: true }).lex(prep.md); }
    catch { toks = [{ type: "paragraph", raw: src, text: src, tokens: [{ type: "text", raw: src, text: src }] }] as Token[]; }
    const onEduLink = (kind: string, id: string) => { const r = eduRoute(kind, id); if (r) routerRef.current.push(r as never); };
    return { tokens: toks, ctx: { math: prep.math, size, streaming, tight, center, onEduLink } as Ctx, footnotes: prep.footnotes, cards: cardOwners(toks) };
  }, [text, size, streaming, tight, center]);
  let lastBlock = tokens.length - 1;
  while (lastBlock >= 0 && tokens[lastBlock]!.type === "space") lastBlock--;
  return (
    <View testID={testID}>
      {tokens.map((t, i) => <Block key={i} t={t} k={String(i)} ctx={ctx} fade={streaming} caret={caret && i === lastBlock} cards={cards.get(i)} />)}
      {footnotes.length ? (
        <View style={s.footnotes} testID="md-footnotes">
          {footnotes.map((f, i) => (
            <Text key={f.id} style={s.footnote}><Text style={s.footnoteNum}>{i + 1}  </Text>{withTokens(f.text, ctx, `fn${i}`)}</Text>
          ))}
        </View>
      ) : null}
    </View>
  );
});

const BODY = fs.input;
const hair = StyleSheet.hairlineWidth;
const s = themed(() => StyleSheet.create({
  // Text
  p: { color: colors.text, fontSize: BODY, lineHeight: 24, marginBottom: space(3), fontFamily: font.text },
  pSm: { fontSize: fs.ui, lineHeight: 20, marginBottom: space(2) },
  pLg: { fontSize: fs.h3, lineHeight: 28, fontWeight: weight.medium, letterSpacing: -0.2 },
  pXl: { fontSize: fs.h2, lineHeight: 32, fontWeight: weight.semibold, letterSpacing: -0.4 },
  pInList: { marginBottom: space(1) },
  pQuote: { color: colors.textDim },
  center: { textAlign: "center" },
  h1: { fontSize: fs.h3, lineHeight: 26, fontWeight: weight.semibold, letterSpacing: -0.4, marginTop: space(5), marginBottom: space(2), fontFamily: font.display },
  h2: { fontSize: fs.input, lineHeight: 22, fontWeight: weight.semibold, letterSpacing: -0.2, marginTop: space(5), marginBottom: space(2) },
  h3: { fontSize: fs.read, lineHeight: 22, fontWeight: weight.semibold, letterSpacing: -0.1, marginTop: space(3), marginBottom: space(1) },
  strong: { fontWeight: weight.semibold, color: colors.text },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through", color: colors.textDim },
  codespan: { fontFamily: font.mono, fontSize: fs.ui, backgroundColor: colors.surface3, color: colors.text, borderRadius: radius.xs },
  codespanPad: { fontFamily: font.text },
  link: { color: colors.accent, textDecorationLine: "underline", textDecorationColor: colors.accent },
  fileLink: { color: colors.accent, fontWeight: weight.medium },
  caret: { color: colors.accent, fontWeight: weight.regular },
  // Media
  image: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.field, backgroundColor: colors.hover, marginBottom: space(3) },
  cardSkeleton: { height: 120, borderRadius: radius.lg, backgroundColor: colors.hover, marginBottom: space(3) },
  // Code card
  code: { backgroundColor: colors.codeBg, borderRadius: radius.field, marginBottom: space(3), borderWidth: borderW, borderColor: colors.hairline, overflow: "hidden" },
  codeHead: { flexDirection: "row", alignItems: "center", gap: space(1), paddingLeft: space(3), paddingRight: space(1), minHeight: height.md },
  codeLang: { flex: 1, fontSize: fs.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
  codeBtn: { width: height.sm, height: height.sm, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  codePad: { paddingHorizontal: space(3), paddingBottom: space(3), paddingTop: space(1) },
  codeText: { fontFamily: font.mono, fontSize: fs.label, lineHeight: 20, color: colors.text },
  // Math
  mathInline: { fontFamily: font.math, fontSize: BODY, fontStyle: "italic", color: colors.text },
  mathBlock: { marginBottom: space(3) },
  mathBlockIn: { paddingVertical: space(2), minWidth: "100%", justifyContent: "center" },
  mathSvgDisplay: { alignSelf: "center", paddingVertical: 2 },
  mathDisplay: { fontFamily: font.math, fontSize: fs.h3, lineHeight: 30, fontStyle: "italic", color: colors.text, textAlign: "center" },
  sup: { fontSize: fs.caption, lineHeight: 14, ...(Platform.OS === "web" ? { verticalAlign: "super" } as object : {}) },
  sub: { fontSize: fs.caption, lineHeight: 14, ...(Platform.OS === "web" ? { verticalAlign: "sub" } as object : {}) },
  // Footnotes
  fnref: { fontSize: fs.caption, lineHeight: 14, color: colors.accentStrong, fontWeight: weight.semibold },
  footnotes: { marginTop: space(1), paddingTop: space(3), borderTopWidth: hair, borderTopColor: colors.border, marginBottom: space(2) },
  footnote: { fontSize: fs.label, lineHeight: 18, color: colors.textDim, marginBottom: space(1), fontFamily: font.text },
  footnoteNum: { color: colors.accentStrong, fontWeight: weight.semibold },
  // Quote and callout
  quote: { borderLeftWidth: 3, borderLeftColor: colors.borderStrong, paddingLeft: space(3), marginBottom: space(3) },
  callout: { borderRadius: radius.field, padding: space(3), marginBottom: space(3), backgroundColor: colors.surface2, borderWidth: borderW, borderColor: colors.hairline },
  calloutHead: { flexDirection: "row", alignItems: "center", gap: space(2), marginBottom: space(1) },
  calloutTitle: { fontSize: fs.label, lineHeight: 18, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text },
  // Lists
  li: { flexDirection: "row", gap: space(1), paddingRight: space(1) },
  bullet: { color: colors.textDim, fontSize: BODY, lineHeight: 24, width: 20, textAlign: "center" },
  num: { textAlign: "right", paddingRight: 4, fontVariant: ["tabular-nums"] },
  taskSlot: { width: 20, height: 24, justifyContent: "center", alignItems: "flex-start" },
  taskBox: { width: 16, height: 16, borderRadius: 5, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  taskBoxOn: { backgroundColor: colors.fill, borderColor: colors.fill },
  hr: { height: hair, backgroundColor: colors.border, marginVertical: space(5) },
  // Table: a radius-12 hairline frame, a muted header on surface-2, hairlines between rows only.
  table: { borderWidth: borderW, borderColor: colors.hairline, borderRadius: radius.field, overflow: "hidden" },
  tr: { flexDirection: "row", borderBottomWidth: hair, borderBottomColor: colors.border },
  trHead: { backgroundColor: colors.surface2 },
  td: { color: colors.text, fontSize: fs.ui, lineHeight: 20, paddingHorizontal: space(3), paddingVertical: 10, fontFamily: font.text },
  th: { fontWeight: weight.semibold, fontSize: fs.label, color: colors.textDim },
  tableFade: { position: "absolute", right: 0, top: 0, bottom: 0, width: 28, borderTopRightRadius: radius.field, borderBottomRightRadius: radius.field },
  stack: { borderWidth: borderW, borderColor: colors.hairline, borderRadius: radius.field, overflow: "hidden", marginBottom: space(3) },
  stackRow: { paddingHorizontal: space(3), paddingVertical: 10, borderBottomWidth: hair, borderBottomColor: colors.border },
  stackLine: { color: colors.text, fontSize: fs.ui, lineHeight: 20, fontFamily: font.text },
  stackKey: { color: colors.textDim, fontSize: fs.label, fontWeight: weight.semibold },
}));
