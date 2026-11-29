// One quiz question: prompt (markdown + math) and the answer input for its kind, with instant feedback colours.
// Shared by the inline quiz card in chat and the full-screen quiz / test player.
import { Ionicons } from "@expo/vector-icons";
import type { AnswerReply } from "@hermes/client/edu";
import type { QuizQuestion, QuizResponse } from "@hermes/protocol";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KIND_LABEL, letter, move, toggleMulti } from "@/lib/learn/quiz";
import { colors, font, radius, space, themed, type } from "@/theme";
import { Markdown } from "../Markdown";
import { CheckMark, tap } from "../ui";

type Mark = "none" | "picked" | "right" | "wrong" | "missed";

/** Which choices to colour after a practice answer: the server's `expected` names the right choice text(s). */
function markOf(q: QuizQuestion, id: string, md: string, response: QuizResponse | null, fb: AnswerReply | null): Mark {
  const picked = Array.isArray(response) ? response.includes(id) : response === id;
  if (!fb) return picked ? "picked" : "none";
  const expected = fb.expected ?? null;
  const isRight = expected !== null
    ? (q.kind === "multi" ? expected.split(", ").includes(md) : expected === md)
    : picked && fb.correct;
  if (expected === null) return picked ? (fb.correct ? "right" : "wrong") : "none";
  if (picked) return isRight ? "right" : "wrong";
  return isRight ? "missed" : "none";
}

export function QuestionView({ q, index, total, response, onChange, feedback, locked, compact, onSubmit }: {
  q: QuizQuestion; index: number; total: number; response: QuizResponse | null; onChange: (r: QuizResponse) => void;
  /** The checked answer (practice: with explanation and expected; tests: just stored). */
  feedback: AnswerReply | null; locked?: boolean; compact?: boolean;
  /** Enter on a one-line answer checks it. */
  onSubmit?: () => void;
}) {
  const disabled = locked || !!feedback;
  return (
    <View testID={`question-${index}`}>
      <Text style={qs.kind}>{`${index + 1} of ${total} · ${KIND_LABEL[q.kind]}${q.points !== 1 ? ` · ${q.points} pts` : ""}`}</Text>
      <Markdown text={q.prompt_md} size={compact ? "md" : "lg"} />
      <View style={{ gap: space(2), marginTop: space(1) }}>
        {q.kind === "mcq" || q.kind === "multi" ? (q.choices ?? []).map((c, i) => {
          const mark = markOf(q, c.id, c.md, response, feedback);
          return (
            <ChoiceRow key={c.id} index={i} md={c.md} mark={mark} square={q.kind === "multi"} disabled={disabled} testID={`choice-${c.id}`}
              onPress={() => onChange(q.kind === "multi" ? toggleMulti(response, c.id) : c.id)} />
          );
        }) : null}
        {q.kind === "truefalse" ? (
          <View style={{ flexDirection: "row", gap: space(2) }}>
            {[true, false].map((v) => {
              const picked = response === v;
              const right = feedback?.expected ? feedback.expected === (v ? "True" : "False") : picked && feedback?.correct;
              const mark: Mark = !feedback ? (picked ? "picked" : "none") : picked ? (right ? "right" : "wrong") : right ? "missed" : "none";
              return (
                <Pressable key={String(v)} disabled={disabled} onPress={() => { tap(); onChange(v); }} testID={`choice-${v}`} accessibilityRole="button" accessibilityState={{ selected: picked }}
                  style={[qs.tf, MARK_STYLE[mark]]}>
                  <Text style={[qs.tfText, mark === "right" || mark === "missed" ? { color: colors.successText } : mark === "wrong" ? { color: colors.dangerText } : null]}>{v ? "True" : "False"}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {q.kind === "order" ? <OrderList q={q} order={Array.isArray(response) ? response.map(String) : []} onChange={onChange} disabled={disabled} correct={feedback?.correct} /> : null}
        {["fill", "numeric", "math", "short"].includes(q.kind) ? (
          <View>
            <TextInput
              testID="answer-input"
              value={typeof response === "string" ? response : response === null ? "" : String(response)}
              onChangeText={(t) => onChange(t)}
              editable={!disabled}
              placeholder={q.kind === "math" ? "Type an expression, e.g. 4t + 3" : q.kind === "numeric" ? `Number${q.unit ? ` (${q.unit})` : ""}` : q.kind === "short" ? "Write your answer" : "Your answer"}
              placeholderTextColor={colors.placeholder}
              selectionColor={colors.accent}
              autoCapitalize="none"
              autoCorrect={q.kind === "short"}
              keyboardType={q.kind === "numeric" ? "numbers-and-punctuation" : "default"}
              multiline={q.kind === "short"}
              returnKeyType={q.kind === "short" ? "default" : "done"}
              onSubmitEditing={q.kind === "short" ? undefined : onSubmit}
              submitBehavior={q.kind === "short" ? "newline" : "blurAndSubmit"}
              style={[qs.input, q.kind === "math" && qs.mono, q.kind === "short" && { minHeight: 96, textAlignVertical: "top", paddingTop: 12 },
                feedback ? { borderColor: feedback.correct ? colors.success : colors.danger } : null]}
            />
            {q.kind === "math" ? <Text style={[type.small, { marginTop: 6 }]}>Use ^ for powers, * or a space to multiply, sqrt(), sin(), pi.</Text> : null}
          </View>
        ) : null}
      </View>
      {feedback ? <FeedbackView fb={feedback} q={q} /> : null}
    </View>
  );
}

// Picked = the selection look (accent); green / red only once the answer is checked.
const MARK_STYLE = themed((): Record<Mark, object> => ({
  none: {},
  picked: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  right: { borderColor: colors.success, backgroundColor: colors.successSoft },
  missed: { borderColor: colors.success, borderStyle: "dashed" as const },
  wrong: { borderColor: colors.danger, backgroundColor: colors.dangerSoft },
}));

function ChoiceRow({ index, md, mark, square, disabled, onPress, testID }: { index: number; md: string; mark: Mark; square: boolean; disabled: boolean; onPress: () => void; testID: string }) {
  const on = mark === "picked" || mark === "right" || mark === "wrong";
  const icon = mark === "right" || mark === "missed" ? "checkmark" : mark === "wrong" ? "close" : null;
  const tint = mark === "right" || mark === "missed" ? colors.success : mark === "wrong" ? colors.danger : colors.accent;
  return (
    <Pressable onPress={() => { tap(); onPress(); }} disabled={disabled} testID={testID} accessibilityRole={square ? "checkbox" : "radio"} accessibilityState={{ checked: on }}
      style={({ pressed }) => [qs.choice, MARK_STYLE[mark], pressed && !disabled && { opacity: 0.8 }]}>
      <View style={[qs.letter, square && { borderRadius: 8 }, on && { backgroundColor: tint, borderColor: tint }]}>
        {icon === "checkmark" ? <CheckMark size={16} color={on ? "#FFFFFF" : tint} stroke={2.6} /> : icon ? <Ionicons name={icon} size={16} color="#FFFFFF" /> : <Text style={[qs.letterText, on && { color: "#FFFFFF" }]}>{letter(index)}</Text>}
      </View>
      <View style={{ flex: 1 }}><Markdown text={md} size="md" tight /></View>
    </Pressable>
  );
}

function OrderList({ q, order, onChange, disabled, correct }: { q: QuizQuestion; order: string[]; onChange: (r: string[]) => void; disabled: boolean; correct?: boolean }) {
  const byId = new Map((q.choices ?? []).map((c) => [c.id, c.md]));
  return (
    <View style={{ gap: space(2) }}>
      {order.map((id, i) => (
        <View key={id} style={[qs.choice, correct === true && MARK_STYLE.right, correct === false && MARK_STYLE.wrong]} testID={`order-${id}`}>
          <View style={qs.letter}><Text style={qs.letterText}>{i + 1}</Text></View>
          <View style={{ flex: 1 }}><Markdown text={byId.get(id) ?? id} tight /></View>
          {!disabled ? (
            <View style={{ flexDirection: "row" }}>
              <Pressable hitSlop={6} disabled={i === 0} onPress={() => { tap(); onChange(move(order, i, i - 1)); }} accessibilityLabel="Move up" style={qs.arrow}>
                <Ionicons name="chevron-up" size={18} color={i === 0 ? colors.textFaint : colors.text} />
              </Pressable>
              <Pressable hitSlop={6} disabled={i === order.length - 1} onPress={() => { tap(); onChange(move(order, i, i + 1)); }} accessibilityLabel="Move down" style={qs.arrow}>
                <Ionicons name="chevron-down" size={18} color={i === order.length - 1 ? colors.textFaint : colors.text} />
              </Pressable>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** Correct / not quite, with the explanation and expected answer when the server shares them (practice mode). */
export function FeedbackView({ fb, q }: { fb: AnswerReply; q: QuizQuestion }) {
  const partial = !fb.correct && fb.score > 0;
  const tone = fb.correct ? colors.successText : partial ? colors.warnText : colors.dangerText;
  const bg = fb.correct ? colors.successSoft : partial ? colors.warnSoft : colors.dangerSoft;
  const reveal = fb.explanation_md || fb.feedback_md || (!fb.correct && fb.expected && q.kind !== "mcq" && q.kind !== "multi" && q.kind !== "truefalse");
  return (
    <View style={[qs.fb, { backgroundColor: bg }]} testID={fb.correct ? "feedback-correct" : "feedback-wrong"}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {fb.correct ? <CheckMark size={18} color={colors.success} /> : <Ionicons name={partial ? "ellipse-outline" : "close-circle"} size={18} color={tone} />}
        <Text style={{ color: tone, fontWeight: "600", fontSize: 15, lineHeight: 22 }}>{fb.correct ? "Correct" : partial ? `Partly right · ${fb.score}/${fb.max}` : "Not quite"}</Text>
      </View>
      {reveal ? (
        <View style={{ marginTop: space(2) }}>
          {fb.feedback_md ? <Markdown text={fb.feedback_md} size="sm" tight /> : null}
          {!fb.correct && fb.expected && q.kind !== "mcq" && q.kind !== "multi" && q.kind !== "truefalse" ? (
            <Markdown text={`**Answer:** ${q.kind === "math" && !/\$/.test(fb.expected) ? `$${fb.expected}$` : fb.expected}`} size="sm" tight />
          ) : null}
          {fb.explanation_md ? <View style={{ marginTop: space(1) }}><Markdown text={fb.explanation_md} size="sm" tight /></View> : null}
        </View>
      ) : null}
    </View>
  );
}

const qs = themed(() => StyleSheet.create({
  kind: { ...type.caption, color: colors.textDim, fontWeight: "500", marginBottom: space(2) },
  choice: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 52, paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.field, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  letter: { width: 28, height: 28, borderRadius: radius.full, borderWidth: 1, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  letterText: { color: colors.textDim, fontWeight: "600", fontSize: 13 },
  tf: { flex: 1, minHeight: 52, borderRadius: radius.field, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface },
  tfText: { color: colors.text, fontSize: 16, fontWeight: "600" },
  // The system field look (44 high, 12 px corners, strong hairline); a bare TextInput because the answer needs its own submit behaviour.
  input: { backgroundColor: colors.surface, borderRadius: radius.field, borderWidth: 1, borderColor: colors.borderStrong, paddingHorizontal: 14, minHeight: 44, color: colors.text, fontSize: 16, fontFamily: font.text },
  mono: { fontFamily: font.mono },
  arrow: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  fb: { marginTop: space(3), padding: space(3), borderRadius: radius.field },
}));
