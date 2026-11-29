// Notices for turns the instance closed (a restart, a cut-off scheduled task) in the 23 app languages. The mobile app has
// no i18n framework yet: this table mirrors apps/app-assets/messages/app/*.json app.chat.message (same keys, same text), picks
// the device language (Intl), falls back to English per key. QA 2026-10-29 UX-PERM-6.
export type NoticeKey = "restarted" | "restartedResumed" | "continue" | "partial" | "automationStopped" | "wentWrong";
type Table = Partial<Record<NoticeKey, string>>;

const STRINGS: Record<string, Table> = {
  "en": { restarted: "Vixi restarted while working on this.", restartedResumed: "Vixi restarted and picked this up again.", continue: "Continue", partial: "This didn’t finish. Some steps may already have run.", automationStopped: "A scheduled task was interrupted. Some steps may already have run.", wentWrong: "Something went wrong." },
  "ar": { restarted: "أُعيد تشغيل Vixi أثناء العمل على هذا.", restartedResumed: "أُعيد تشغيل Vixi واستأنف العمل على هذا.", continue: "متابعة", partial: "لم يكتمل هذا. ربما نُفِّذت بعض الخطوات بالفعل.", automationStopped: "توقفت مهمة مجدولة. ربما نُفِّذت بعض الخطوات بالفعل.", wentWrong: "حدث خطأ ما." },
  "de": { restarted: "Vixi wurde neu gestartet, während es daran gearbeitet hat.", restartedResumed: "Vixi wurde neu gestartet und hat hier weitergemacht.", continue: "Fortsetzen", partial: "Das wurde nicht fertig. Einige Schritte wurden vielleicht schon ausgeführt.", automationStopped: "Eine geplante Aufgabe wurde unterbrochen. Einige Schritte wurden vielleicht schon ausgeführt.", wentWrong: "Etwas ist schiefgelaufen." },
  "es": { restarted: "Vixi se reinició mientras trabajaba en esto.", restartedResumed: "Vixi se reinició y retomó esto.", continue: "Continuar", partial: "Esto no terminó. Puede que algunos pasos ya se hayan ejecutado.", automationStopped: "Se interrumpió una tarea programada. Puede que algunos pasos ya se hayan ejecutado.", wentWrong: "Algo salió mal." },
  "fa": { restarted: "Vixi هنگام کار روی این دوباره راه‌اندازی شد.", restartedResumed: "Vixi دوباره راه‌اندازی شد و این کار را از سر گرفت.", continue: "ادامه", partial: "این کار تمام نشد. ممکن است برخی مراحل از قبل انجام شده باشند.", automationStopped: "یک کار زمان‌بندی‌شده متوقف شد. ممکن است برخی مراحل از قبل انجام شده باشند.", wentWrong: "مشکلی پیش آمد." },
  "fr": { restarted: "Vixi a redémarré pendant qu’il travaillait là-dessus.", restartedResumed: "Vixi a redémarré et a repris ce travail.", continue: "Continuer", partial: "Ceci n’est pas allé au bout. Certaines étapes ont peut-être déjà été exécutées.", automationStopped: "Une tâche planifiée a été interrompue. Certaines étapes ont peut-être déjà été exécutées.", wentWrong: "Une erreur s’est produite." },
  "he": { restarted: "Vixi הופעל מחדש בזמן שעבד על זה.", restartedResumed: "Vixi הופעל מחדש והמשיך מאותה נקודה.", continue: "המשך", partial: "זה לא הסתיים. ייתכן שחלק מהשלבים כבר בוצעו.", automationStopped: "משימה מתוזמנת נקטעה. ייתכן שחלק מהשלבים כבר בוצעו.", wentWrong: "משהו השתבש." },
  "hi": { restarted: "इस पर काम करते समय Vixi फिर से शुरू हो गया।", restartedResumed: "Vixi फिर से शुरू हुआ और इसे दोबारा उठा लिया।", continue: "जारी रखें", partial: "यह पूरा नहीं हुआ। कुछ चरण शायद पहले ही चल चुके हैं।", automationStopped: "एक शेड्यूल किया गया काम रुक गया। कुछ चरण शायद पहले ही चल चुके हैं।", wentWrong: "कुछ गड़बड़ हो गई।" },
  "id": { restarted: "Vixi dimulai ulang saat mengerjakan ini.", restartedResumed: "Vixi dimulai ulang dan melanjutkan ini lagi.", continue: "Lanjutkan", partial: "Ini tidak selesai. Beberapa langkah mungkin sudah berjalan.", automationStopped: "Tugas terjadwal terhenti. Beberapa langkah mungkin sudah berjalan.", wentWrong: "Terjadi kesalahan." },
  "it": { restarted: "Vixi si è riavviato mentre ci lavorava.", restartedResumed: "Vixi si è riavviato e ha ripreso da qui.", continue: "Continua", partial: "Non è stato completato. Alcuni passaggi potrebbero essere già stati eseguiti.", automationStopped: "Un’attività pianificata è stata interrotta. Alcuni passaggi potrebbero essere già stati eseguiti.", wentWrong: "Qualcosa è andato storto." },
  "ja": { restarted: "作業中に Vixi が再起動しました。", restartedResumed: "Vixi が再起動し、作業を再開しました。", continue: "続ける", partial: "完了しませんでした。一部の手順はすでに実行された可能性があります。", automationStopped: "スケジュールされたタスクが中断されました。一部の手順はすでに実行された可能性があります。", wentWrong: "問題が発生しました。" },
  "ko": { restarted: "작업 중에 Vixi가 다시 시작되었습니다.", restartedResumed: "Vixi가 다시 시작되어 이 작업을 이어서 했습니다.", continue: "계속", partial: "완료되지 않았습니다. 일부 단계는 이미 실행되었을 수 있습니다.", automationStopped: "예약된 작업이 중단되었습니다. 일부 단계는 이미 실행되었을 수 있습니다.", wentWrong: "문제가 생겼어요." },
  "nl": { restarted: "Vixi is opnieuw gestart terwijl het hieraan werkte.", restartedResumed: "Vixi is opnieuw gestart en heeft dit weer opgepakt.", continue: "Doorgaan", partial: "Dit is niet afgerond. Sommige stappen zijn misschien al uitgevoerd.", automationStopped: "Een geplande taak is onderbroken. Sommige stappen zijn misschien al uitgevoerd.", wentWrong: "Er ging iets mis." },
  "pl": { restarted: "Vixi uruchomił się ponownie podczas pracy nad tym.", restartedResumed: "Vixi uruchomił się ponownie i wrócił do tego.", continue: "Kontynuuj", partial: "To się nie dokończyło. Niektóre kroki mogły już zostać wykonane.", automationStopped: "Zaplanowane zadanie zostało przerwane. Niektóre kroki mogły już zostać wykonane.", wentWrong: "Coś poszło nie tak." },
  "pt-BR": { restarted: "O Vixi reiniciou enquanto trabalhava nisso.", restartedResumed: "O Vixi reiniciou e retomou isso.", continue: "Continuar", partial: "Isso não terminou. Algumas etapas podem já ter sido executadas.", automationStopped: "Uma tarefa agendada foi interrompida. Algumas etapas podem já ter sido executadas.", wentWrong: "Algo deu errado." },
  "ru": { restarted: "Vixi перезапустился во время работы над этим.", restartedResumed: "Vixi перезапустился и снова взялся за это.", continue: "Продолжить", partial: "Это не завершилось. Некоторые шаги, возможно, уже выполнены.", automationStopped: "Запланированная задача прервалась. Некоторые шаги, возможно, уже выполнены.", wentWrong: "Что-то пошло не так." },
  "sv": { restarted: "Vixi startade om medan den arbetade med det här.", restartedResumed: "Vixi startade om och tog upp det här igen.", continue: "Fortsätt", partial: "Det här blev inte klart. Vissa steg kan redan ha körts.", automationStopped: "En schemalagd uppgift avbröts. Vissa steg kan redan ha körts.", wentWrong: "Något gick fel." },
  "th": { restarted: "Vixi รีสตาร์ตขณะกำลังทำงานนี้", restartedResumed: "Vixi รีสตาร์ตและกลับมาทำงานนี้ต่อแล้ว", continue: "ทำต่อ", partial: "งานนี้ยังไม่เสร็จ บางขั้นตอนอาจทำไปแล้ว", automationStopped: "งานที่ตั้งเวลาไว้ถูกขัดจังหวะ บางขั้นตอนอาจทำไปแล้ว", wentWrong: "มีบางอย่างผิดพลาด" },
  "tr": { restarted: "Vixi bunun üzerinde çalışırken yeniden başladı.", restartedResumed: "Vixi yeniden başladı ve buna kaldığı yerden devam etti.", continue: "Devam et", partial: "Bu tamamlanmadı. Bazı adımlar zaten çalışmış olabilir.", automationStopped: "Zamanlanmış bir görev kesildi. Bazı adımlar zaten çalışmış olabilir.", wentWrong: "Bir şeyler ters gitti." },
  "uk": { restarted: "Vixi перезапустився під час роботи над цим.", restartedResumed: "Vixi перезапустився й знову взявся за це.", continue: "Продовжити", partial: "Це не завершилося. Деякі кроки, можливо, вже виконано.", automationStopped: "Заплановане завдання перервано. Деякі кроки, можливо, вже виконано.", wentWrong: "Щось пішло не так." },
  "vi": { restarted: "Vixi đã khởi động lại khi đang làm việc này.", restartedResumed: "Vixi đã khởi động lại và tiếp tục việc này.", continue: "Tiếp tục", partial: "Việc này chưa hoàn tất. Một số bước có thể đã chạy.", automationStopped: "Một tác vụ đã lên lịch bị gián đoạn. Một số bước có thể đã chạy.", wentWrong: "Đã xảy ra lỗi." },
  "zh-CN": { restarted: "Vixi 在处理此事时重新启动了。", restartedResumed: "Vixi 重新启动后已继续处理此事。", continue: "继续", partial: "此操作未完成。部分步骤可能已经执行。", automationStopped: "一项定时任务被中断。部分步骤可能已经执行。", wentWrong: "出了点问题。" },
  "zh-TW": { restarted: "Vixi 在處理此事時重新啟動了。", restartedResumed: "Vixi 重新啟動後已繼續處理此事。", continue: "繼續", partial: "此操作未完成。部分步驟可能已經執行。", automationStopped: "一項排定的工作被中斷。部分步驟可能已經執行。", wentWrong: "發生錯誤。" },
};

/** "pt-BR" → "pt-BR", "zh-Hant-TW" → "zh-TW", "de-AT" → "de"; null when the app has no such language. */
export function noticeLocale(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const t = tag.replace("_", "-");
  if (STRINGS[t]) return t;
  const [lang, ...rest] = t.split("-");
  if (lang === "zh") return rest.some((x) => /^(Hant|TW|HK|MO)$/i.test(x)) ? "zh-TW" : "zh-CN";
  if (lang === "pt") return "pt-BR";
  if (lang === "iw") return "he";
  if (lang === "in") return "id";
  return lang && STRINGS[lang] ? lang : null;
}

let current: string | null | undefined;
function deviceLocale(): string | null {
  if (current === undefined) {
    try { current = noticeLocale(Intl.DateTimeFormat().resolvedOptions().locale); } catch { current = null; }
  }
  return current;
}

/** The notice in the device language (English when missing). `locale`: for tests. */
export function nt(key: NoticeKey, locale: string | null = deviceLocale()): string {
  return (locale && STRINGS[locale]?.[key]) || STRINGS.en![key]!;
}
