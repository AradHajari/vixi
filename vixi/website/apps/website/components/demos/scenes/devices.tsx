import { AppTile, Ico } from "../icons";
import { Fit } from "../fit";
import { ApprovalCard, ResultCard, TutiFigure, Wave, cx, sendAt, TYPE_AT, CPS } from "../kit";
import { PhoneFrame } from "../phone";
import { prog, typed } from "../timeline";
import { localized } from "../i18n";
import { HOLD, type Scene } from "./types";

export const devices = localized((tr): Scene => {
const s = tr.sub("demos.scenes.devices");
const prompt = s("prompt");
const S = sendAt(prompt);
const T = {
  heard: S + 500, mac: S + 1300, search: S + 1500, filter: S + 2300, found: S + 2900, browser: S + 3500, fill1: S + 4300, fill2: S + 4800,
  pdfCard: S + 5000, approve: S + 5800, allow: S + 7800, sign: S + 7900, sent: S + 8900, ping: S + 9300, reply: S + 9500, done: S + 10800,
};
const FILES: Array<{ n: string; k: string; lumen?: boolean; folder?: boolean }> = [
  { n: "Gym_contract.pdf", k: s("files.0"), lumen: true },
  { n: "Gym_rules.docx", k: s("files.1"), lumen: true },
  { n: s("files.2.name"), k: "Keynote" },
  { n: s("files.3.name"), k: s("folder"), folder: true },
  { n: s("files.4.name"), k: s("folder"), folder: true },
];

function Line({ d, on }: { d: string; on: boolean }) {
  return (
    <>
      <path d={d} fill="none" stroke="var(--d-line)" strokeWidth="1.5" />
      <path d={d} fill="none" stroke="url(#dm-dev-g)" strokeWidth="2.5" strokeLinecap="round" className={cx("dm-line-flow dm-t", on ? "opacity-100" : "opacity-0")} />
    </>
  );
}

function Stage({ t }: { t: number }) {
  const listening = t >= TYPE_AT && t < S;
  const transcript = typed(prompt, t, TYPE_AT, CPS);
  const toMac = t >= T.mac && t < T.ping;
  const ping = t >= T.ping;
  const browser = t >= T.browser;
  const sig = prog(t, T.sign, T.sign + 900);
  return (
    <div className="relative h-[430px] w-[660px]">
      <svg className="absolute inset-0" width="660" height="430" aria-hidden>
        <defs>
          <linearGradient id="dm-dev-g" x1="0" x2="1"><stop offset="0" stopColor="#8b7cff" /><stop offset=".4" stopColor="#5ec8ff" /><stop offset=".75" stopColor="#5fe3b0" /><stop offset="1" stopColor="#ffb38a" /></linearGradient>
        </defs>
        {/* The request runs straight from the phone to the Mac, and the result back to the watch. No hub. */}
        <Line d="M 110 96 C 150 24, 420 24, 460 92" on={(t >= S - 200 && t < T.mac + 400) || toMac || ping} />
        <Line d="M 150 360 C 170 372, 190 372, 200 362" on={ping} />
      </svg>
      {/* phone */}
      <div className="absolute left-[34px] top-[96px]">
        <PhoneFrame width={152}>
          <div className="relative h-full px-3 pt-2 text-[11px]">
            {ping && (
              <div className="dm-sheet absolute inset-x-2 top-1 z-10 rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2 shadow-[var(--d-raise)]">
                <p className="flex items-center gap-1.5 text-[10px] font-semibold">Vixi <span className="ms-auto font-normal text-(--d-muted)">{s("now")}</span></p>
                <p className="mt-0.5 text-[10.5px] leading-[14px]">{s("answer")}</p>
              </div>
            )}
            <div className="flex h-full flex-col items-center justify-center gap-2 pb-6 text-center">
              {t < S ? (
                <>
                  <p className="text-[12px] font-semibold">Hey Vixi</p>
                  <Wave bars={7} h={20} className={cx("text-(--d-iris) dm-t", listening ? "opacity-100" : "opacity-30")} />
                  <p className="min-h-[56px] text-[11px] leading-[15px] text-(--d-muted)">{transcript.replace(/^Hey Vixi, /, "")}</p>
                </>
              ) : (
                <>
                  <TutiFigure size={42} />
                  <p className="text-[11px] font-semibold">{ping ? tr("demos.ui.done") : s("onIt")}</p>
                  {!ping && <p className="text-[10.5px] leading-[14px] text-(--d-muted)">{s("onYourMac")}</p>}
                </>
              )}
            </div>
          </div>
        </PhoneFrame>
      </div>
      {/* watch */}
      <div className="absolute left-[200px] top-[322px] flex h-[78px] w-[64px] flex-col items-center justify-center rounded-[20px] border-[4px] border-[#1c1c24] bg-black text-white shadow-[var(--d-raise)]">
        {ping ? <span className="dm-pop flex flex-col items-center gap-0.5"><span className="inline-flex size-6 items-center justify-center rounded-full bg-(--d-success)"><Ico name="check" size={14} stroke={2.8} /></span><span className="text-[9px] font-semibold">{tr("demos.ui.done")}</span></span> : <span className="text-[15px] font-semibold tabular-nums">9:41</span>}
      </div>
      {/* laptop */}
      <div className="absolute left-[270px] top-[92px]">
        <div className="h-[244px] w-[372px] rounded-[14px] border-[7px] border-[#1c1c24] bg-(--d-paper) shadow-[0_24px_50px_-26px_rgba(20,15,60,.5)]">
          <div className="relative h-full overflow-hidden rounded-[7px] bg-(--d-mist)">
            {!browser ? (
              <div className={cx("absolute inset-3 flex flex-col overflow-hidden rounded-[10px] border border-(--d-line) bg-(--d-paper) dm-t", t >= T.mac ? "opacity-100" : "opacity-40")}>
                <div className="flex h-8 items-center gap-2 border-b border-(--d-line) px-2.5">
                  <AppTile app="files" size={16} />
                  <span className="text-[11px] font-semibold">{s("documents")}</span>
                  <span className="ms-auto flex h-5 w-28 items-center gap-1 rounded-md bg-(--d-mist) px-1.5 text-[10px]"><Ico name="search" size={10} className="text-(--d-muted)" />{typed(s("query"), t, T.search, 9)}</span>
                </div>
                <ul className="flex-1 px-1.5 py-1">
                  {FILES.map((f) => {
                    const hide = !f.lumen && t >= T.filter;
                    const hit = f.n === FILES[0].n && t >= T.found;
                    return (
                      <li key={f.n} className={cx("grid dm-t", hide ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]")}>
                        <div className="min-h-0 overflow-hidden">
                          <div className={cx("flex items-center gap-2 rounded-md px-1.5 py-1 text-[11px] dm-t", hit && "bg-(--d-iris) text-white")}>
                            <Ico name={f.folder ? "folder" : "file"} size={13} />
                            <span className="flex-1 truncate">{f.n}</span>
                            <span className={cx("text-[9.5px]", hit ? "text-white/75" : "text-(--d-muted)")}>{f.k}</span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div className="dm-fade absolute inset-0 flex flex-col">
                <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-(--d-line) bg-(--d-cloud) px-2">
                  <span className="flex gap-1">{[0, 1, 2].map((i) => <span key={i} className="size-1.5 rounded-full bg-(--d-line)" />)}</span>
                  <span className="mx-auto flex h-4.5 items-center gap-1 rounded bg-(--d-mist) px-2 text-[9px] text-(--d-muted)"><Ico name="lock" size={8} /><span dir="ltr">sign.marlowstudio.co/msa-v3</span></span>
                </div>
                <div className="relative mx-auto mt-2 w-[250px] flex-1 rounded-t-md bg-(--d-paper) px-4 pt-3 shadow-[0_0_0_1px_var(--d-line)]">
                  <p className="text-[10.5px] font-semibold">{s("docTitle")}</p>
                  <div className="mt-1.5 space-y-1">{[90, 100, 84, 96, 70].map((w, i) => <div key={i} className="h-[3px] rounded bg-(--d-line)" style={{ width: `${w}%` }} />)}</div>
                  <div className="mt-2.5 grid grid-cols-2 gap-2 text-[8.5px]">
                    <div className={cx("rounded border px-1.5 py-1 dm-t", t >= T.fill1 ? "border-(--d-iris) bg-(--d-iris-soft)" : "border-(--d-line)")}><p className="text-(--d-muted)">{s("name")}</p><p className="font-semibold">{t >= T.fill1 ? s("nameValue") : " "}</p></div>
                    <div className={cx("rounded border px-1.5 py-1 dm-t", t >= T.fill2 ? "border-(--d-iris) bg-(--d-iris-soft)" : "border-(--d-line)")}><p className="text-(--d-muted)">{s("date")}</p><p className="font-semibold">{t >= T.fill2 ? s("dateValue") : " "}</p></div>
                  </div>
                  <div className="relative mt-2 h-[44px] rounded border border-dashed border-(--d-iris)">
                    <span className="absolute -top-2 start-1.5 rounded bg-(--d-iris) px-1 text-[7.5px] font-semibold text-white">{s("signHere")}</span>
                    <svg viewBox="0 0 200 40" className="absolute inset-0 h-full w-full" aria-hidden>
                      <path d="M10 28 C 22 6, 30 6, 32 24 S 46 34, 52 18 S 66 6, 70 22 C 74 34, 86 30, 92 20 S 108 12, 116 24 C 122 32, 140 18, 160 20" fill="none" stroke="var(--d-ink)" strokeWidth="2" strokeLinecap="round"
                        pathLength={1} strokeDasharray="1" strokeDashoffset={1 - sig} />
                    </svg>
                  </div>
                  {t >= T.sent && <p className="dm-pop absolute inset-x-3 bottom-2 flex items-center justify-center gap-1 rounded-full bg-(--d-success) py-1 text-[9px] font-semibold text-white"><Ico name="check" size={9} stroke={3} />{s("sent")}</p>}
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="-mx-[17px] h-[12px] w-[420px] rounded-b-[12px] bg-[linear-gradient(#d7d7de,#a9a9b3)] shadow-[0_10px_20px_-10px_rgba(0,0,0,.4)]" />
        <p className="mt-2 text-center text-[11px] text-(--d-muted)">{tr("demos.surfaces.yourMac")}</p>
      </div>
    </div>
  );
}

function Surface({ t }: { t: number }) {
  return (
    <div className="h-full overflow-hidden rounded-[18px] border border-(--d-line) bg-(--d-paper) shadow-[var(--d-raise)]">
      <Fit w={660} h={430}><Stage t={t} /></Fit>
    </div>
  );
}

return {
  app: "mac",
  appLabel: s("appLabel"),
  duration: T.done + HOLD,
  Surface,
  chat: {
    prompt,
    voice: true,
    status: [[T.heard, s("status.0")], [T.mac, s("status.1")], [T.browser, s("status.2")], [T.approve, s("status.3")], [T.sign, s("status.4")], [T.ping, s("status.5")]],
    steps: [
      { label: s("steps.0"), at: T.mac, done: T.browser },
      { label: s("steps.1"), at: T.browser, done: T.approve },
    ],
    blocks: [
      {
        at: T.pdfCard,
        node: () => (
          <ResultCard
            icon={<span className="flex h-10 w-8 flex-col gap-[3px] rounded-[4px] border border-(--d-line) bg-(--d-paper) p-1.5" aria-hidden>{[100, 80, 100, 60].map((w, i) => <span key={i} className="h-[2px] rounded bg-(--d-line)" style={{ width: `${w}%` }} />)}</span>}
            title="Gym_contract.pdf" right={<span className="rounded-full border border-(--d-line) px-2 py-0.5 text-[11px] font-medium">{s("open")}</span>} />
        ),
      },
      {
        at: T.approve,
        node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Sign" title={s("approval.title")}
            rows={[[s("approval.sendTo"), s("approval.recipient")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ),
      },
      { at: T.reply, text: s("answer") },
    ],
    doneAt: T.done,
    doneLabel: tr("demos.ui.done"),
  },
};
});
