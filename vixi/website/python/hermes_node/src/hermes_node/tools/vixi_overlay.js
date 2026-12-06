/*
 * The "Vixi is using this tab" indicator for SAFARI (docs/BROWSER.md). PLAIN JS, no imports. Injected with AppleScript
 * `do JavaScript` (page main world) by python/hermes_node/src/hermes_node/tools/safari.py. It is the Safari twin of the
 * Chrome extension's apps/browser-extension/src/page/overlay.ts: same look and behaviour (red outline, dark glass bar with the
 * Vixi symbol logo, "Vixi is using this tab", Take over / Stop; after a few quiet seconds the bar shrinks to the logo and Stop,
 * and Stop never leaves or moves), same 23 locales (the table below is generated from
 * apps/browser-extension/src/page/overlay-i18n.ts by python/hermes_node/scripts/sync_overlay_strings.py; a test keeps
 * them identical).
 *
 * Safari has no tab groups and no extension channel, so:
 *   - the pill's buttons write the user's choice to window.__vixiCtl ({state: "takeover" | "stopped" | "active"}) and
 *     the node reads it (every call, and every ~1.5 s while Vixi holds the tab);
 *   - the tab itself is marked by a leading diamond in document.title ("◆ Page title"), kept up to date when the page
 *     changes its own title, and removed again when Vixi lets go of the tab.
 * One host <div> on <html> with a CLOSED shadow root (page CSS and scripts cannot reach inside; the page agent's
 * snapshot / text never see it: it carries data-vixi-overlay). Host and outline are pointer-events:none: the user keeps
 * working in the tab. Styles go through a constructable stylesheet (strict page CSPs do not block that).
 *
 *   window.__vixiOverlay.apply({op: "set"|"hide"|"show"|"interactive"|"remove"|"cursor"|"cursor-hide", state, noteKey, noteArg, note, interactive,
 *                               x, y, action: "move"|"click"|"dblclick"|"rightclick"|"type"|"scroll"|"hover"|"drag", labelKey, labelArg, label, dir, to: {x, y}})
 *
 * The AI cursor (op "cursor") is the twin of the one in the Chrome overlay (page/overlay.ts): a pointer-events:none arrow with a
 * label pill ("Clicking Sign in") that glides to what Vixi is about to click / type into / scroll / hover / drag, ripples on a
 * click, and otherwise RESTS in the bottom-right corner with a status label ("Reading the page", "Typing", "Scrolling" ...), returning
 * there after each mouse action; it fades out a few quiet seconds after the last message. `apply` returns {ms}: how long the glide takes, so the
 * node can time the real input after it. The same file also serves Vixi's own Chrome window (chrome_cdp.py), where only cursor ops
 * are sent: the outline and the bar stay off until the first "set".
 */
(function () {
  "use strict";
  var VERSION = 1;
  var g = window;
  if (g.__vixiOverlay && g.__vixiOverlay.version === VERSION) return "present";
  if (g.__vixiOverlay && g.__vixiOverlay.apply) {
    try { g.__vixiOverlay.apply({ op: "remove" }); } catch (e) { /* an older overlay hands over */ }
  }

  var MARK = "◆ ";
  // STRINGS-BEGIN (generated)
  var STRINGS = {
    "en": {"using": "Vixi is using this tab", "takeover": "Take over", "stop": "Stop", "control": "You're in control", "handback": "Hand back to Vixi", "stopped": "Vixi stopped", "resume": "Let Vixi continue", "dismiss": "Dismiss", "emulating": "Emulating {0}", "dialog": "A page dialog is open"},
    "fr": {"using": "Vixi utilise cet onglet", "takeover": "Prendre la main", "stop": "Arrêter", "control": "Vous avez la main", "handback": "Rendre la main à Vixi", "stopped": "Vixi s'est arrêté", "resume": "Laisser Vixi continuer", "dismiss": "Fermer", "emulating": "Émulation : {0}", "dialog": "Une boîte de dialogue est ouverte"},
    "es": {"using": "Vixi está usando esta pestaña", "takeover": "Tomar el control", "stop": "Detener", "control": "Tú tienes el control", "handback": "Devolver a Vixi", "stopped": "Vixi se detuvo", "resume": "Dejar que Vixi continúe", "dismiss": "Descartar", "emulating": "Emulando {0}", "dialog": "Hay un diálogo abierto en la página"},
    "de": {"using": "Vixi nutzt diesen Tab", "takeover": "Übernehmen", "stop": "Stopp", "control": "Du hast die Kontrolle", "handback": "An Vixi zurückgeben", "stopped": "Vixi wurde gestoppt", "resume": "Vixi weitermachen lassen", "dismiss": "Schließen", "emulating": "Emuliert: {0}", "dialog": "Ein Seitendialog ist geöffnet"},
    "it": {"using": "Vixi sta usando questa scheda", "takeover": "Prendi il controllo", "stop": "Ferma", "control": "Hai il controllo", "handback": "Restituisci a Vixi", "stopped": "Vixi si è fermato", "resume": "Lascia continuare Vixi", "dismiss": "Chiudi", "emulating": "Emulazione: {0}", "dialog": "Una finestra di dialogo è aperta"},
    "pt-BR": {"using": "O Vixi está usando esta aba", "takeover": "Assumir o controle", "stop": "Parar", "control": "Você está no controle", "handback": "Devolver ao Vixi", "stopped": "O Vixi parou", "resume": "Deixar o Vixi continuar", "dismiss": "Dispensar", "emulating": "Emulando {0}", "dialog": "Há uma caixa de diálogo aberta"},
    "nl": {"using": "Vixi gebruikt dit tabblad", "takeover": "Overnemen", "stop": "Stop", "control": "Jij hebt de controle", "handback": "Teruggeven aan Vixi", "stopped": "Vixi is gestopt", "resume": "Vixi laten doorgaan", "dismiss": "Sluiten", "emulating": "Emuleert {0}", "dialog": "Er is een dialoogvenster open"},
    "sv": {"using": "Vixi använder den här fliken", "takeover": "Ta över", "stop": "Stoppa", "control": "Du har kontrollen", "handback": "Lämna tillbaka till Vixi", "stopped": "Vixi stoppades", "resume": "Låt Vixi fortsätta", "dismiss": "Avfärda", "emulating": "Emulerar {0}", "dialog": "En dialogruta är öppen"},
    "pl": {"using": "Vixi używa tej karty", "takeover": "Przejmij", "stop": "Zatrzymaj", "control": "Ty sterujesz", "handback": "Oddaj Vixi", "stopped": "Vixi się zatrzymał", "resume": "Pozwól Vixi kontynuować", "dismiss": "Zamknij", "emulating": "Emulacja: {0}", "dialog": "Otwarte jest okno dialogowe"},
    "tr": {"using": "Vixi bu sekmeyi kullanıyor", "takeover": "Devral", "stop": "Durdur", "control": "Kontrol sende", "handback": "Vixi'ye geri ver", "stopped": "Vixi durdu", "resume": "Vixi devam etsin", "dismiss": "Kapat", "emulating": "Öykünülen: {0}", "dialog": "Sayfada bir iletişim kutusu açık"},
    "ru": {"using": "Vixi использует эту вкладку", "takeover": "Перехватить", "stop": "Остановить", "control": "Вы управляете", "handback": "Вернуть Vixi", "stopped": "Vixi остановлен", "resume": "Разрешить Vixi продолжить", "dismiss": "Скрыть", "emulating": "Эмуляция: {0}", "dialog": "На странице открыто диалоговое окно"},
    "uk": {"using": "Vixi використовує цю вкладку", "takeover": "Перейняти", "stop": "Зупинити", "control": "Керуєте ви", "handback": "Повернути Vixi", "stopped": "Vixi зупинено", "resume": "Дозволити Vixi продовжити", "dismiss": "Сховати", "emulating": "Емуляція: {0}", "dialog": "На сторінці відкрито діалогове вікно"},
    "ja": {"using": "Vixi がこのタブを使用中", "takeover": "引き継ぐ", "stop": "停止", "control": "あなたが操作中", "handback": "Vixi に戻す", "stopped": "Vixi を停止しました", "resume": "Vixi に続けさせる", "dismiss": "閉じる", "emulating": "{0} をエミュレート中", "dialog": "ページのダイアログが開いています"},
    "ko": {"using": "Vixi가 이 탭을 사용 중", "takeover": "직접 제어", "stop": "중지", "control": "직접 제어 중", "handback": "Vixi에게 돌려주기", "stopped": "Vixi가 중지됨", "resume": "Vixi 계속하게 하기", "dismiss": "닫기", "emulating": "{0} 에뮬레이션 중", "dialog": "페이지 대화상자가 열려 있음"},
    "zh-CN": {"using": "Vixi 正在使用此标签页", "takeover": "接管", "stop": "停止", "control": "由你控制", "handback": "交还给 Vixi", "stopped": "Vixi 已停止", "resume": "让 Vixi 继续", "dismiss": "关闭", "emulating": "正在模拟 {0}", "dialog": "页面对话框已打开"},
    "zh-TW": {"using": "Vixi 正在使用此分頁", "takeover": "接手", "stop": "停止", "control": "由你控制", "handback": "交還給 Vixi", "stopped": "Vixi 已停止", "resume": "讓 Vixi 繼續", "dismiss": "關閉", "emulating": "正在模擬 {0}", "dialog": "頁面對話方塊已開啟"},
    "hi": {"using": "Vixi इस टैब का उपयोग कर रहा है", "takeover": "कंट्रोल लें", "stop": "रोकें", "control": "कंट्रोल आपके पास है", "handback": "Vixi को लौटाएं", "stopped": "Vixi रुक गया", "resume": "Vixi को जारी रखने दें", "dismiss": "बंद करें", "emulating": "{0} का अनुकरण", "dialog": "पेज पर एक डायलॉग खुला है"},
    "id": {"using": "Vixi sedang memakai tab ini", "takeover": "Ambil alih", "stop": "Berhenti", "control": "Anda yang mengendalikan", "handback": "Kembalikan ke Vixi", "stopped": "Vixi dihentikan", "resume": "Biarkan Vixi melanjutkan", "dismiss": "Tutup", "emulating": "Meniru {0}", "dialog": "Ada dialog terbuka di halaman"},
    "vi": {"using": "Vixi đang dùng thẻ này", "takeover": "Tiếp quản", "stop": "Dừng", "control": "Bạn đang điều khiển", "handback": "Trả lại cho Vixi", "stopped": "Vixi đã dừng", "resume": "Cho Vixi tiếp tục", "dismiss": "Đóng", "emulating": "Đang giả lập {0}", "dialog": "Hộp thoại của trang đang mở"},
    "th": {"using": "Vixi กำลังใช้แท็บนี้", "takeover": "เข้าควบคุม", "stop": "หยุด", "control": "คุณกำลังควบคุม", "handback": "ส่งคืนให้ Vixi", "stopped": "Vixi หยุดแล้ว", "resume": "ให้ Vixi ทำต่อ", "dismiss": "ปิด", "emulating": "กำลังจำลอง {0}", "dialog": "มีกล่องโต้ตอบเปิดอยู่ในหน้า"},
    "ar": {"using": "Vixi يستخدم هذا التبويب", "takeover": "تولَّ التحكم", "stop": "إيقاف", "control": "أنت المتحكم", "handback": "إعادة التحكم إلى Vixi", "stopped": "توقف Vixi", "resume": "دع Vixi يكمل", "dismiss": "إغلاق", "emulating": "محاكاة {0}", "dialog": "يوجد مربع حوار مفتوح في الصفحة"},
    "fa": {"using": "Vixi از این زبانه استفاده می‌کند", "takeover": "کنترل را بگیر", "stop": "توقف", "control": "کنترل با شماست", "handback": "بازگرداندن به Vixi", "stopped": "Vixi متوقف شد", "resume": "اجازهٔ ادامه به Vixi", "dismiss": "بستن", "emulating": "شبیه‌سازی {0}", "dialog": "یک پنجرهٔ گفتگو باز است"},
    "he": {"using": "Vixi משתמש בכרטיסייה הזו", "takeover": "קח שליטה", "stop": "עצור", "control": "השליטה אצלך", "handback": "החזר ל-Vixi", "stopped": "Vixi נעצר", "resume": "תן ל-Vixi להמשיך", "dismiss": "סגור", "emulating": "מדמה {0}", "dialog": "תיבת דו-שיח פתוחה בעמוד"},
  };
  // STRINGS-END
  // CURSOR-STRINGS-BEGIN (generated)
  var CURSOR_STRINGS = {
    "en": {"click": "Clicking {0}", "clickAny": "Clicking", "type": "Typing in {0}", "typeAny": "Typing", "typePw": "Typing in Password", "scrollDown": "Scrolling down", "scrollUp": "Scrolling up", "scrollTop": "Scrolling to the top", "scrollBottom": "Scrolling to the bottom", "hover": "Hovering over {0}", "hoverAny": "Hovering", "drag": "Dragging {0}", "dragAny": "Dragging", "press": "Pressing {0}", "pressAny": "Pressing a key", "open": "Opening {0}", "openAny": "Opening a page", "back": "Going back", "forward": "Going forward", "reload": "Reloading the page", "reading": "Reading the page", "looking": "Looking at the page", "checking": "Checking the page", "waiting": "Waiting for the page", "viewing": "Viewing the page", "searching": "Searching the page", "finishing": "Finishing a file", "working": "Working…", "stillWorking": "Still working…", "dblclick": "Double-clicking {0}", "dblclickAny": "Double-clicking", "rightclick": "Right-clicking {0}", "rightclickAny": "Right-clicking", "upload": "Uploading a file", "select": "Selecting {0}", "selectAny": "Selecting an option"},
    "fr": {"click": "Clic sur {0}", "clickAny": "Clic", "type": "Saisie dans {0}", "typeAny": "Saisie", "typePw": "Saisie dans Mot de passe", "scrollDown": "Défilement vers le bas", "scrollUp": "Défilement vers le haut", "scrollTop": "Défilement jusqu'en haut", "scrollBottom": "Défilement jusqu'en bas", "hover": "Survol de {0}", "hoverAny": "Survol", "drag": "Glissement de {0}", "dragAny": "Glissement", "press": "Appui sur {0}", "pressAny": "Appui sur une touche", "open": "Ouverture de {0}", "openAny": "Ouverture d'une page", "back": "Retour en arrière", "forward": "Page suivante", "reload": "Rechargement de la page", "reading": "Lecture de la page", "looking": "Examen de la page", "checking": "Vérification de la page", "waiting": "Attente de la page", "viewing": "Examen de la page", "searching": "Recherche dans la page", "finishing": "Finalisation d'un fichier", "working": "Travail en cours…", "stillWorking": "Toujours en cours…", "dblclick": "Double-clic sur {0}", "dblclickAny": "Double-clic", "rightclick": "Clic droit sur {0}", "rightclickAny": "Clic droit", "upload": "Envoi d'un fichier", "select": "Sélection de {0}", "selectAny": "Sélection d'une option"},
    "es": {"click": "Haciendo clic en {0}", "clickAny": "Haciendo clic", "type": "Escribiendo en {0}", "typeAny": "Escribiendo", "typePw": "Escribiendo en Contraseña", "scrollDown": "Desplazando hacia abajo", "scrollUp": "Desplazando hacia arriba", "scrollTop": "Desplazando al principio", "scrollBottom": "Desplazando al final", "hover": "Pasando el cursor por {0}", "hoverAny": "Pasando el cursor", "drag": "Arrastrando {0}", "dragAny": "Arrastrando", "press": "Pulsando {0}", "pressAny": "Pulsando una tecla", "open": "Abriendo {0}", "openAny": "Abriendo una página", "back": "Volviendo atrás", "forward": "Avanzando", "reload": "Recargando la página", "reading": "Leyendo la página", "looking": "Mirando la página", "checking": "Comprobando la página", "waiting": "Esperando la página", "viewing": "Viendo la página", "searching": "Buscando en la página", "finishing": "Terminando un archivo", "working": "Trabajando…", "stillWorking": "Sigue trabajando…", "dblclick": "Haciendo doble clic en {0}", "dblclickAny": "Haciendo doble clic", "rightclick": "Haciendo clic derecho en {0}", "rightclickAny": "Haciendo clic derecho", "upload": "Subiendo un archivo", "select": "Seleccionando {0}", "selectAny": "Seleccionando una opción"},
    "de": {"click": "Klickt auf {0}", "clickAny": "Klickt", "type": "Tippt in {0}", "typeAny": "Tippt", "typePw": "Tippt in Passwort", "scrollDown": "Scrollt nach unten", "scrollUp": "Scrollt nach oben", "scrollTop": "Scrollt nach ganz oben", "scrollBottom": "Scrollt ganz nach unten", "hover": "Fährt über {0}", "hoverAny": "Fährt mit der Maus darüber", "drag": "Zieht {0}", "dragAny": "Zieht", "press": "Drückt {0}", "pressAny": "Drückt eine Taste", "open": "Öffnet {0}", "openAny": "Öffnet eine Seite", "back": "Geht zurück", "forward": "Geht vor", "reload": "Lädt die Seite neu", "reading": "Liest die Seite", "looking": "Betrachtet die Seite", "checking": "Prüft die Seite", "waiting": "Wartet auf die Seite", "viewing": "Betrachtet die Seite", "searching": "Durchsucht die Seite", "finishing": "Schließt eine Datei ab", "working": "Arbeitet…", "stillWorking": "Arbeitet noch…", "dblclick": "Doppelklickt auf {0}", "dblclickAny": "Doppelklickt", "rightclick": "Klickt mit rechts auf {0}", "rightclickAny": "Klickt mit rechts", "upload": "Lädt eine Datei hoch", "select": "Wählt {0} aus", "selectAny": "Wählt eine Option aus"},
    "it": {"click": "Clic su {0}", "clickAny": "Clic", "type": "Scrittura in {0}", "typeAny": "Scrittura", "typePw": "Scrittura in Password", "scrollDown": "Scorrimento verso il basso", "scrollUp": "Scorrimento verso l'alto", "scrollTop": "Scorrimento in cima", "scrollBottom": "Scorrimento in fondo", "hover": "Passaggio su {0}", "hoverAny": "Passaggio del cursore", "drag": "Trascinamento di {0}", "dragAny": "Trascinamento", "press": "Pressione di {0}", "pressAny": "Pressione di un tasto", "open": "Apertura di {0}", "openAny": "Apertura di una pagina", "back": "Ritorno alla pagina precedente", "forward": "Avanzamento", "reload": "Ricaricamento della pagina", "reading": "Lettura della pagina", "looking": "Esame della pagina", "checking": "Controllo della pagina", "waiting": "In attesa della pagina", "viewing": "Visualizzazione della pagina", "searching": "Ricerca nella pagina", "finishing": "Completamento di un file", "working": "Elaborazione…", "stillWorking": "Ancora in corso…", "dblclick": "Doppio clic su {0}", "dblclickAny": "Doppio clic", "rightclick": "Clic destro su {0}", "rightclickAny": "Clic destro", "upload": "Caricamento di un file", "select": "Selezione di {0}", "selectAny": "Selezione di un'opzione"},
    "pt-BR": {"click": "Clicando em {0}", "clickAny": "Clicando", "type": "Digitando em {0}", "typeAny": "Digitando", "typePw": "Digitando em Senha", "scrollDown": "Rolando para baixo", "scrollUp": "Rolando para cima", "scrollTop": "Rolando até o topo", "scrollBottom": "Rolando até o fim", "hover": "Passando o mouse em {0}", "hoverAny": "Passando o mouse", "drag": "Arrastando {0}", "dragAny": "Arrastando", "press": "Pressionando {0}", "pressAny": "Pressionando uma tecla", "open": "Abrindo {0}", "openAny": "Abrindo uma página", "back": "Voltando", "forward": "Avançando", "reload": "Recarregando a página", "reading": "Lendo a página", "looking": "Olhando a página", "checking": "Verificando a página", "waiting": "Aguardando a página", "viewing": "Vendo a página", "searching": "Procurando na página", "finishing": "Finalizando um arquivo", "working": "Trabalhando…", "stillWorking": "Ainda trabalhando…", "dblclick": "Dando duplo clique em {0}", "dblclickAny": "Dando duplo clique", "rightclick": "Clicando com o botão direito em {0}", "rightclickAny": "Clicando com o botão direito", "upload": "Enviando um arquivo", "select": "Selecionando {0}", "selectAny": "Selecionando uma opção"},
    "nl": {"click": "Klikt op {0}", "clickAny": "Klikt", "type": "Typt in {0}", "typeAny": "Typt", "typePw": "Typt in Wachtwoord", "scrollDown": "Scrolt omlaag", "scrollUp": "Scrolt omhoog", "scrollTop": "Scrolt naar boven", "scrollBottom": "Scrolt naar beneden", "hover": "Beweegt over {0}", "hoverAny": "Beweegt de muis", "drag": "Sleept {0}", "dragAny": "Sleept", "press": "Drukt op {0}", "pressAny": "Drukt op een toets", "open": "Opent {0}", "openAny": "Opent een pagina", "back": "Gaat terug", "forward": "Gaat vooruit", "reload": "Laadt de pagina opnieuw", "reading": "De pagina lezen", "looking": "Naar de pagina kijken", "checking": "De pagina controleren", "waiting": "Wachten op de pagina", "viewing": "Bekijkt de pagina", "searching": "Doorzoekt de pagina", "finishing": "Rondt een bestand af", "working": "Werkt…", "stillWorking": "Werkt nog…", "dblclick": "Dubbelklikt op {0}", "dblclickAny": "Dubbelklikt", "rightclick": "Klikt met rechts op {0}", "rightclickAny": "Klikt met rechts", "upload": "Uploadt een bestand", "select": "Selecteert {0}", "selectAny": "Selecteert een optie"},
    "sv": {"click": "Klickar på {0}", "clickAny": "Klickar", "type": "Skriver i {0}", "typeAny": "Skriver", "typePw": "Skriver i Lösenord", "scrollDown": "Rullar nedåt", "scrollUp": "Rullar uppåt", "scrollTop": "Rullar till toppen", "scrollBottom": "Rullar till botten", "hover": "Pekar på {0}", "hoverAny": "Pekar", "drag": "Drar {0}", "dragAny": "Drar", "press": "Trycker på {0}", "pressAny": "Trycker på en tangent", "open": "Öppnar {0}", "openAny": "Öppnar en sida", "back": "Går tillbaka", "forward": "Går framåt", "reload": "Laddar om sidan", "reading": "Läser sidan", "looking": "Tittar på sidan", "checking": "Kontrollerar sidan", "waiting": "Väntar på sidan", "viewing": "Tittar på sidan", "searching": "Söker på sidan", "finishing": "Slutför en fil", "working": "Arbetar…", "stillWorking": "Arbetar fortfarande…", "dblclick": "Dubbelklickar på {0}", "dblclickAny": "Dubbelklickar", "rightclick": "Högerklickar på {0}", "rightclickAny": "Högerklickar", "upload": "Laddar upp en fil", "select": "Väljer {0}", "selectAny": "Väljer ett alternativ"},
    "pl": {"click": "Klika {0}", "clickAny": "Klika", "type": "Wpisuje w polu {0}", "typeAny": "Wpisuje", "typePw": "Wpisuje w polu Hasło", "scrollDown": "Przewija w dół", "scrollUp": "Przewija w górę", "scrollTop": "Przewija na górę", "scrollBottom": "Przewija na dół", "hover": "Najeżdża na {0}", "hoverAny": "Najeżdża kursorem", "drag": "Przeciąga {0}", "dragAny": "Przeciąga", "press": "Naciska {0}", "pressAny": "Naciska klawisz", "open": "Otwiera {0}", "openAny": "Otwiera stronę", "back": "Wraca", "forward": "Idzie dalej", "reload": "Odświeża stronę", "reading": "Czytanie strony", "looking": "Przeglądanie strony", "checking": "Sprawdzanie strony", "waiting": "Oczekiwanie na stronę", "viewing": "Przegląda stronę", "searching": "Przeszukuje stronę", "finishing": "Kończy plik", "working": "Pracuje…", "stillWorking": "Nadal pracuje…", "dblclick": "Klika dwukrotnie {0}", "dblclickAny": "Klika dwukrotnie", "rightclick": "Klika prawym przyciskiem {0}", "rightclickAny": "Klika prawym przyciskiem", "upload": "Przesyła plik", "select": "Wybiera {0}", "selectAny": "Wybiera opcję"},
    "tr": {"click": "{0} öğesine tıklanıyor", "clickAny": "Tıklanıyor", "type": "{0} alanına yazılıyor", "typeAny": "Yazılıyor", "typePw": "Parola alanına yazılıyor", "scrollDown": "Aşağı kaydırılıyor", "scrollUp": "Yukarı kaydırılıyor", "scrollTop": "En üste kaydırılıyor", "scrollBottom": "En alta kaydırılıyor", "hover": "İmleç {0} üzerine getiriliyor", "hoverAny": "İmleç getiriliyor", "drag": "{0} sürükleniyor", "dragAny": "Sürükleniyor", "press": "{0} tuşuna basılıyor", "pressAny": "Bir tuşa basılıyor", "open": "{0} açılıyor", "openAny": "Bir sayfa açılıyor", "back": "Geri gidiliyor", "forward": "İleri gidiliyor", "reload": "Sayfa yenileniyor", "reading": "Sayfa okunuyor", "looking": "Sayfaya bakılıyor", "checking": "Sayfa kontrol ediliyor", "waiting": "Sayfa bekleniyor", "viewing": "Sayfa görüntüleniyor", "searching": "Sayfada arama yapılıyor", "finishing": "Bir dosya tamamlanıyor", "working": "Çalışıyor…", "stillWorking": "Hâlâ çalışıyor…", "dblclick": "{0} öğesine çift tıklanıyor", "dblclickAny": "Çift tıklanıyor", "rightclick": "{0} öğesine sağ tıklanıyor", "rightclickAny": "Sağ tıklanıyor", "upload": "Bir dosya yükleniyor", "select": "{0} seçiliyor", "selectAny": "Bir seçenek seçiliyor"},
    "ru": {"click": "Клик по {0}", "clickAny": "Клик", "type": "Ввод в поле {0}", "typeAny": "Ввод текста", "typePw": "Ввод в поле Пароль", "scrollDown": "Прокрутка вниз", "scrollUp": "Прокрутка вверх", "scrollTop": "Прокрутка к началу", "scrollBottom": "Прокрутка к концу", "hover": "Наведение на {0}", "hoverAny": "Наведение курсора", "drag": "Перетаскивание {0}", "dragAny": "Перетаскивание", "press": "Нажатие {0}", "pressAny": "Нажатие клавиши", "open": "Открытие {0}", "openAny": "Открытие страницы", "back": "Переход назад", "forward": "Переход вперёд", "reload": "Перезагрузка страницы", "reading": "Читаю страницу", "looking": "Смотрю на страницу", "checking": "Проверяю страницу", "waiting": "Жду страницу", "viewing": "Просмотр страницы", "searching": "Поиск на странице", "finishing": "Завершение файла", "working": "Работа…", "stillWorking": "Всё ещё работает…", "dblclick": "Двойной клик по {0}", "dblclickAny": "Двойной клик", "rightclick": "Правый клик по {0}", "rightclickAny": "Правый клик", "upload": "Загрузка файла", "select": "Выбор {0}", "selectAny": "Выбор варианта"},
    "uk": {"click": "Клік по {0}", "clickAny": "Клік", "type": "Введення в поле {0}", "typeAny": "Введення тексту", "typePw": "Введення в поле Пароль", "scrollDown": "Прокручування вниз", "scrollUp": "Прокручування вгору", "scrollTop": "Прокручування до початку", "scrollBottom": "Прокручування до кінця", "hover": "Наведення на {0}", "hoverAny": "Наведення курсора", "drag": "Перетягування {0}", "dragAny": "Перетягування", "press": "Натискання {0}", "pressAny": "Натискання клавіші", "open": "Відкриття {0}", "openAny": "Відкриття сторінки", "back": "Перехід назад", "forward": "Перехід уперед", "reload": "Перезавантаження сторінки", "reading": "Читаю сторінку", "looking": "Дивлюся на сторінку", "checking": "Перевіряю сторінку", "waiting": "Чекаю на сторінку", "viewing": "Перегляд сторінки", "searching": "Пошук на сторінці", "finishing": "Завершення файлу", "working": "Робота…", "stillWorking": "Усе ще працює…", "dblclick": "Подвійний клік по {0}", "dblclickAny": "Подвійний клік", "rightclick": "Правий клік по {0}", "rightclickAny": "Правий клік", "upload": "Завантаження файлу", "select": "Вибір {0}", "selectAny": "Вибір варіанта"},
    "ja": {"click": "{0} をクリック中", "clickAny": "クリック中", "type": "{0} に入力中", "typeAny": "入力中", "typePw": "パスワード欄に入力中", "scrollDown": "下にスクロール中", "scrollUp": "上にスクロール中", "scrollTop": "一番上にスクロール中", "scrollBottom": "一番下にスクロール中", "hover": "{0} にポインタを合わせ中", "hoverAny": "ポインタを合わせ中", "drag": "{0} をドラッグ中", "dragAny": "ドラッグ中", "press": "{0} キーを押下中", "pressAny": "キーを押下中", "open": "{0} を開いています", "openAny": "ページを開いています", "back": "戻っています", "forward": "進んでいます", "reload": "ページを再読み込み中", "reading": "ページを読んでいます", "looking": "ページを見ています", "checking": "ページを確認しています", "waiting": "ページを待っています", "viewing": "ページを表示中", "searching": "ページ内を検索中", "finishing": "ファイルを仕上げ中", "working": "作業中…", "stillWorking": "まだ作業中…", "dblclick": "{0} をダブルクリック中", "dblclickAny": "ダブルクリック中", "rightclick": "{0} を右クリック中", "rightclickAny": "右クリック中", "upload": "ファイルをアップロード中", "select": "{0} を選択中", "selectAny": "オプションを選択中"},
    "ko": {"click": "{0} 클릭 중", "clickAny": "클릭 중", "type": "{0}에 입력 중", "typeAny": "입력 중", "typePw": "비밀번호 입력 중", "scrollDown": "아래로 스크롤 중", "scrollUp": "위로 스크롤 중", "scrollTop": "맨 위로 스크롤 중", "scrollBottom": "맨 아래로 스크롤 중", "hover": "{0} 위에 마우스 올리는 중", "hoverAny": "마우스 올리는 중", "drag": "{0} 드래그 중", "dragAny": "드래그 중", "press": "{0} 키 누르는 중", "pressAny": "키 누르는 중", "open": "{0} 여는 중", "openAny": "페이지 여는 중", "back": "뒤로 이동 중", "forward": "앞으로 이동 중", "reload": "페이지 새로고침 중", "reading": "페이지 읽는 중", "looking": "페이지 보는 중", "checking": "페이지 확인 중", "waiting": "페이지 기다리는 중", "viewing": "페이지 보는 중", "searching": "페이지에서 검색 중", "finishing": "파일 마무리하는 중", "working": "작업 중…", "stillWorking": "아직 작업 중…", "dblclick": "{0} 더블클릭 중", "dblclickAny": "더블클릭 중", "rightclick": "{0} 오른쪽 클릭 중", "rightclickAny": "오른쪽 클릭 중", "upload": "파일 업로드 중", "select": "{0} 선택 중", "selectAny": "옵션 선택 중"},
    "zh-CN": {"click": "正在点击 {0}", "clickAny": "正在点击", "type": "正在 {0} 中输入", "typeAny": "正在输入", "typePw": "正在密码框中输入", "scrollDown": "正在向下滚动", "scrollUp": "正在向上滚动", "scrollTop": "正在滚动到顶部", "scrollBottom": "正在滚动到底部", "hover": "正在悬停在 {0} 上", "hoverAny": "正在悬停", "drag": "正在拖动 {0}", "dragAny": "正在拖动", "press": "正在按下 {0}", "pressAny": "正在按键", "open": "正在打开 {0}", "openAny": "正在打开页面", "back": "正在返回", "forward": "正在前进", "reload": "正在刷新页面", "reading": "正在阅读页面", "looking": "正在查看页面", "checking": "正在检查页面", "waiting": "正在等待页面", "viewing": "正在查看页面", "searching": "正在页面中搜索", "finishing": "正在完成文件", "working": "正在处理…", "stillWorking": "仍在处理…", "dblclick": "正在双击 {0}", "dblclickAny": "正在双击", "rightclick": "正在右键点击 {0}", "rightclickAny": "正在右键点击", "upload": "正在上传文件", "select": "正在选择 {0}", "selectAny": "正在选择选项"},
    "zh-TW": {"click": "正在點擊 {0}", "clickAny": "正在點擊", "type": "正在 {0} 中輸入", "typeAny": "正在輸入", "typePw": "正在密碼欄中輸入", "scrollDown": "正在向下捲動", "scrollUp": "正在向上捲動", "scrollTop": "正在捲動到頂端", "scrollBottom": "正在捲動到底部", "hover": "正在將游標移到 {0}", "hoverAny": "正在移動游標", "drag": "正在拖曳 {0}", "dragAny": "正在拖曳", "press": "正在按下 {0}", "pressAny": "正在按鍵", "open": "正在開啟 {0}", "openAny": "正在開啟頁面", "back": "正在返回", "forward": "正在前進", "reload": "正在重新載入頁面", "reading": "正在閱讀頁面", "looking": "正在查看頁面", "checking": "正在檢查頁面", "waiting": "正在等待頁面", "viewing": "正在檢視頁面", "searching": "正在頁面中搜尋", "finishing": "正在完成檔案", "working": "正在處理…", "stillWorking": "仍在處理…", "dblclick": "正在按兩下 {0}", "dblclickAny": "正在按兩下", "rightclick": "正在按右鍵點擊 {0}", "rightclickAny": "正在按右鍵", "upload": "正在上傳檔案", "select": "正在選取 {0}", "selectAny": "正在選取選項"},
    "hi": {"click": "{0} पर क्लिक कर रहा है", "clickAny": "क्लिक कर रहा है", "type": "{0} में टाइप कर रहा है", "typeAny": "टाइप कर रहा है", "typePw": "पासवर्ड में टाइप कर रहा है", "scrollDown": "नीचे स्क्रॉल कर रहा है", "scrollUp": "ऊपर स्क्रॉल कर रहा है", "scrollTop": "सबसे ऊपर स्क्रॉल कर रहा है", "scrollBottom": "सबसे नीचे स्क्रॉल कर रहा है", "hover": "{0} पर कर्सर ले जा रहा है", "hoverAny": "कर्सर ले जा रहा है", "drag": "{0} को खींच रहा है", "dragAny": "खींच रहा है", "press": "{0} दबा रहा है", "pressAny": "कोई कुंजी दबा रहा है", "open": "{0} खोल रहा है", "openAny": "एक पेज खोल रहा है", "back": "पीछे जा रहा है", "forward": "आगे जा रहा है", "reload": "पेज रीलोड कर रहा है", "reading": "पेज पढ़ रहा है", "looking": "पेज देख रहा है", "checking": "पेज जाँच रहा है", "waiting": "पेज का इंतज़ार कर रहा है", "viewing": "पेज देख रहा है", "searching": "पेज में खोज रहा है", "finishing": "फ़ाइल पूरी कर रहा है", "working": "काम कर रहा है…", "stillWorking": "अब भी काम कर रहा है…", "dblclick": "{0} पर डबल-क्लिक कर रहा है", "dblclickAny": "डबल-क्लिक कर रहा है", "rightclick": "{0} पर राइट-क्लिक कर रहा है", "rightclickAny": "राइट-क्लिक कर रहा है", "upload": "फ़ाइल अपलोड कर रहा है", "select": "{0} चुन रहा है", "selectAny": "विकल्प चुन रहा है"},
    "id": {"click": "Mengklik {0}", "clickAny": "Mengklik", "type": "Mengetik di {0}", "typeAny": "Mengetik", "typePw": "Mengetik di Kata sandi", "scrollDown": "Menggulir ke bawah", "scrollUp": "Menggulir ke atas", "scrollTop": "Menggulir ke paling atas", "scrollBottom": "Menggulir ke paling bawah", "hover": "Mengarahkan kursor ke {0}", "hoverAny": "Mengarahkan kursor", "drag": "Menyeret {0}", "dragAny": "Menyeret", "press": "Menekan {0}", "pressAny": "Menekan sebuah tombol", "open": "Membuka {0}", "openAny": "Membuka sebuah halaman", "back": "Kembali", "forward": "Maju", "reload": "Memuat ulang halaman", "reading": "Membaca halaman", "looking": "Melihat halaman", "checking": "Memeriksa halaman", "waiting": "Menunggu halaman", "viewing": "Melihat halaman", "searching": "Mencari di halaman", "finishing": "Menyelesaikan berkas", "working": "Bekerja…", "stillWorking": "Masih bekerja…", "dblclick": "Mengklik dua kali {0}", "dblclickAny": "Mengklik dua kali", "rightclick": "Mengklik kanan {0}", "rightclickAny": "Mengklik kanan", "upload": "Mengunggah berkas", "select": "Memilih {0}", "selectAny": "Memilih opsi"},
    "vi": {"click": "Đang nhấp vào {0}", "clickAny": "Đang nhấp", "type": "Đang nhập vào {0}", "typeAny": "Đang nhập", "typePw": "Đang nhập vào Mật khẩu", "scrollDown": "Đang cuộn xuống", "scrollUp": "Đang cuộn lên", "scrollTop": "Đang cuộn lên đầu trang", "scrollBottom": "Đang cuộn xuống cuối trang", "hover": "Đang di chuột qua {0}", "hoverAny": "Đang di chuột", "drag": "Đang kéo {0}", "dragAny": "Đang kéo", "press": "Đang nhấn {0}", "pressAny": "Đang nhấn một phím", "open": "Đang mở {0}", "openAny": "Đang mở một trang", "back": "Đang quay lại", "forward": "Đang đi tiếp", "reload": "Đang tải lại trang", "reading": "Đang đọc trang", "looking": "Đang xem trang", "checking": "Đang kiểm tra trang", "waiting": "Đang chờ trang", "viewing": "Đang xem trang", "searching": "Đang tìm trong trang", "finishing": "Đang hoàn tất tệp", "working": "Đang làm việc…", "stillWorking": "Vẫn đang làm việc…", "dblclick": "Đang nhấp đúp vào {0}", "dblclickAny": "Đang nhấp đúp", "rightclick": "Đang nhấp chuột phải vào {0}", "rightclickAny": "Đang nhấp chuột phải", "upload": "Đang tải tệp lên", "select": "Đang chọn {0}", "selectAny": "Đang chọn một tùy chọn"},
    "th": {"click": "กำลังคลิก {0}", "clickAny": "กำลังคลิก", "type": "กำลังพิมพ์ใน {0}", "typeAny": "กำลังพิมพ์", "typePw": "กำลังพิมพ์ในช่องรหัสผ่าน", "scrollDown": "กำลังเลื่อนลง", "scrollUp": "กำลังเลื่อนขึ้น", "scrollTop": "กำลังเลื่อนไปบนสุด", "scrollBottom": "กำลังเลื่อนไปล่างสุด", "hover": "กำลังวางเมาส์เหนือ {0}", "hoverAny": "กำลังวางเมาส์", "drag": "กำลังลาก {0}", "dragAny": "กำลังลาก", "press": "กำลังกด {0}", "pressAny": "กำลังกดปุ่ม", "open": "กำลังเปิด {0}", "openAny": "กำลังเปิดหน้า", "back": "กำลังย้อนกลับ", "forward": "กำลังไปข้างหน้า", "reload": "กำลังโหลดหน้าซ้ำ", "reading": "กำลังอ่านหน้า", "looking": "กำลังดูหน้า", "checking": "กำลังตรวจสอบหน้า", "waiting": "กำลังรอหน้า", "viewing": "กำลังดูหน้า", "searching": "กำลังค้นหาในหน้า", "finishing": "กำลังทำไฟล์ให้เสร็จ", "working": "กำลังทำงาน…", "stillWorking": "ยังทำงานอยู่…", "dblclick": "กำลังดับเบิลคลิก {0}", "dblclickAny": "กำลังดับเบิลคลิก", "rightclick": "กำลังคลิกขวาที่ {0}", "rightclickAny": "กำลังคลิกขวา", "upload": "กำลังอัปโหลดไฟล์", "select": "กำลังเลือก {0}", "selectAny": "กำลังเลือกตัวเลือก"},
    "ar": {"click": "ينقر على {0}", "clickAny": "ينقر", "type": "يكتب في {0}", "typeAny": "يكتب", "typePw": "يكتب في كلمة المرور", "scrollDown": "يمرّر للأسفل", "scrollUp": "يمرّر للأعلى", "scrollTop": "يمرّر إلى الأعلى", "scrollBottom": "يمرّر إلى الأسفل", "hover": "يمرّ فوق {0}", "hoverAny": "يحرّك المؤشر", "drag": "يسحب {0}", "dragAny": "يسحب", "press": "يضغط {0}", "pressAny": "يضغط مفتاحًا", "open": "يفتح {0}", "openAny": "يفتح صفحة", "back": "يعود للخلف", "forward": "ينتقل للأمام", "reload": "يعيد تحميل الصفحة", "reading": "يقرأ الصفحة", "looking": "ينظر إلى الصفحة", "checking": "يفحص الصفحة", "waiting": "ينتظر الصفحة", "viewing": "يعرض الصفحة", "searching": "يبحث في الصفحة", "finishing": "ينهي ملفًا", "working": "يعمل…", "stillWorking": "ما زال يعمل…", "dblclick": "ينقر نقرًا مزدوجًا على {0}", "dblclickAny": "ينقر نقرًا مزدوجًا", "rightclick": "ينقر بزر الماوس الأيمن على {0}", "rightclickAny": "ينقر بزر الماوس الأيمن", "upload": "يرفع ملفًا", "select": "يحدد {0}", "selectAny": "يحدد خيارًا"},
    "fa": {"click": "کلیک روی {0}", "clickAny": "کلیک", "type": "تایپ در {0}", "typeAny": "تایپ", "typePw": "تایپ در رمز عبور", "scrollDown": "اسکرول به پایین", "scrollUp": "اسکرول به بالا", "scrollTop": "اسکرول به بالای صفحه", "scrollBottom": "اسکرول به پایین صفحه", "hover": "قرار دادن نشانگر روی {0}", "hoverAny": "حرکت نشانگر", "drag": "کشیدن {0}", "dragAny": "کشیدن", "press": "فشردن {0}", "pressAny": "فشردن یک کلید", "open": "باز کردن {0}", "openAny": "باز کردن یک صفحه", "back": "بازگشت", "forward": "رفتن به جلو", "reload": "بارگذاری مجدد صفحه", "reading": "در حال خواندن صفحه", "looking": "در حال نگاه کردن به صفحه", "checking": "در حال بررسی صفحه", "waiting": "در انتظار صفحه", "viewing": "مشاهدهٔ صفحه", "searching": "جستجو در صفحه", "finishing": "تکمیل یک فایل", "working": "در حال کار…", "stillWorking": "هنوز در حال کار…", "dblclick": "دوبار کلیک روی {0}", "dblclickAny": "دوبار کلیک", "rightclick": "کلیک راست روی {0}", "rightclickAny": "کلیک راست", "upload": "آپلود یک فایل", "select": "انتخاب {0}", "selectAny": "انتخاب یک گزینه"},
    "he": {"click": "לוחץ על {0}", "clickAny": "לוחץ", "type": "מקליד ב-{0}", "typeAny": "מקליד", "typePw": "מקליד בשדה סיסמה", "scrollDown": "גולל למטה", "scrollUp": "גולל למעלה", "scrollTop": "גולל לראש הדף", "scrollBottom": "גולל לסוף הדף", "hover": "מרחף מעל {0}", "hoverAny": "מרחף עם העכבר", "drag": "גורר את {0}", "dragAny": "גורר", "press": "מקיש {0}", "pressAny": "מקיש על מקש", "open": "פותח את {0}", "openAny": "פותח עמוד", "back": "חוזר אחורה", "forward": "מתקדם קדימה", "reload": "טוען מחדש את העמוד", "reading": "קורא את הדף", "looking": "מסתכל על הדף", "checking": "בודק את הדף", "waiting": "ממתין לדף", "viewing": "צופה בעמוד", "searching": "מחפש בעמוד", "finishing": "מסיים קובץ", "working": "עובד…", "stillWorking": "עדיין עובד…", "dblclick": "לוחץ פעמיים על {0}", "dblclickAny": "לוחץ פעמיים", "rightclick": "לוחץ קליק ימני על {0}", "rightclickAny": "לוחץ קליק ימני", "upload": "מעלה קובץ", "select": "בוחר את {0}", "selectAny": "בוחר אפשרות"},
  };
  // CURSOR-STRINGS-END
  var RTL = { ar: 1, fa: 1, he: 1 };

  function pickLocale(tag) {
    var t = String(tag || "en").replace("_", "-");
    if (STRINGS[t]) return t;
    var lower = t.toLowerCase();
    if (lower.indexOf("pt") === 0) return "pt-BR";
    if (lower.indexOf("zh") === 0) return /hant|tw|hk|mo/.test(lower) ? "zh-TW" : "zh-CN";
    var base = lower.split("-")[0];
    return STRINGS[base] ? base : "en";
  }

  var SQUARES = "M30 0H94A30 30 0 0 1 124 30V94A30 30 0 0 1 94 124H30A30 30 0 0 1 0 94V30A30 30 0 0 1 30 0ZM322 0H386A30 30 0 0 1 416 30V94A30 30 0 0 1 386 124H322A30 30 0 0 1 292 94V30A30 30 0 0 1 322 0ZM30 292H94A30 30 0 0 1 124 322V386A30 30 0 0 1 94 416H30A30 30 0 0 1 0 386V322A30 30 0 0 1 30 292ZM322 292H386A30 30 0 0 1 416 322V386A30 30 0 0 1 386 416H322A30 30 0 0 1 292 386V322A30 30 0 0 1 322 292Z";
  var STAR = "M145 21L197.58 177.06A11 11 0 0 0 218.42 177.06L271 21L271 94A51 51 0 0 0 322 145L395 145L238.94 197.58A11 11 0 0 0 238.94 218.42L395 271L322 271A51 51 0 0 0 271 322L271 395L218.42 238.94A11 11 0 0 0 197.58 238.94L145 395L145 322A51 51 0 0 0 94 271L21 271L177.06 218.42A11 11 0 0 0 177.06 197.58L21 145L94 145A51 51 0 0 0 145 94L145 21Z";

  // The AI cursor's behaviour, the same in overlay.ts: it RESTS in the bottom-right corner with a status label; a mouse action (click,
  // double click, right click, hover, drag) glides it to the target and, about BACK_MS after the action, back to rest; a few quiet
  // seconds (FADE_MS) after the last message it fades out.
  var REST_INSET = 24; // px from the viewport edge to the arrow's far corner
  var ARROW_REACH = 18; // the arrow's body reaches this far right of / below its tip
  var NARROW = 640; // below this width the bar spans the bottom: rest sits above it
  var BAR_CLEAR = 60;
  var BACK_MS = 600;
  var FADE_MS = 3000;
  var STILL_MS = 4000; // a status that lasts this long says "Still working…"
  var STATUS_GAP = 2800; // the same status repeated within this gap is one long step (the node repeats it every 1.5 s)
  var POINTER = { click: 1, dblclick: 1, rightclick: 1, hover: 1, drag: 1 };
  var ARROW = "M3.6 3.1c-1.1-.4-2.1.6-1.7 1.7l6.5 19c.4 1.1 1.9 1.1 2.3 0l3.1-8.2 8.2-3.1c1.1-.4 1.1-1.9 0-2.3L3.6 3.1Z";
  var FONT = "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, \"Noto Sans\", sans-serif";
  var CURSOR_CSS = [
    ".cur { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; opacity: 0; will-change: transform;",
    "  font: 600 12px/16px " + FONT + ";",
    "  transition: transform var(--dur, 380ms) cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms cubic-bezier(0.2, 0.8, 0.2, 1); }",
    ".cur.on { opacity: 1; }",
    ".cur.hidden, .frame.off, .dock.off { display: none; }",
    ".cur-arrow { position: absolute; left: -3px; top: -3px; width: 24px; height: 24px; overflow: visible; transform-origin: 3px 3px;",
    "  filter: drop-shadow(0 1px 1.5px rgba(0,0,0,.4)) drop-shadow(0 5px 10px rgba(0,0,0,.28)); }",
    ".cur-tag { position: absolute; top: 20px; left: 14px; display: inline-flex; align-items: center; gap: 5px; max-width: 280px; white-space: nowrap;",
    "  border-radius: 999px; padding: 3px 10px; color: #fff; background: #5b4ff5;",
    "  box-shadow: 0 0 0 1px rgba(255,255,255,.3), 0 6px 18px -4px rgba(0,0,0,.5); }",
    ".cur[data-h=\"left\"] .cur-tag { left: auto; right: 10px; }",
    ".cur[data-v=\"up\"] .cur-tag { top: auto; bottom: 14px; }",
    "/* At rest (bottom-right corner) the words sit to the left of the arrow, level with it. */",
    ".cur[data-rest] .cur-tag { left: auto; right: 10px; top: -2px; bottom: auto; }",
    ".cur[data-btn=\"right\"] .cur-ripple { border-style: dashed; }",
    ".cur-text { overflow: hidden; text-overflow: ellipsis; }",
    ".cur-typing, .cur-dir { display: none; flex: none; }",
    ".cur-typing { gap: 2px; align-items: center; }",
    ".cur-typing i { width: 3px; height: 3px; border-radius: 50%; background: currentColor; opacity: .35; }",
    ".cur-dir { width: 12px; height: 12px; }",
    ".cur[data-action=\"type\"] .cur-typing { display: inline-flex; }",
    ".cur[data-action=\"scroll\"] .cur-dir { display: block; }",
    ".cur[data-dir=\"up\"] .cur-dir { transform: rotate(180deg); }",
    ".cur-ripple, .cur-halo { position: absolute; left: -14px; top: -14px; width: 28px; height: 28px; border-radius: 50%; opacity: 0; }",
    ".cur-ripple { border: 2px solid #7c6cff; box-shadow: 0 0 0 1px rgba(255,255,255,.6); }",
    ".cur-halo { border: 2px solid #00b8aa; box-shadow: 0 0 0 1px rgba(255,255,255,.5); }",
    ".cur[data-action=\"hover\"] .cur-halo { opacity: .9; }",
    ".cur[data-action=\"drag\"] .cur-halo { opacity: .9; background: rgba(124,108,255,.28); border-color: #7c6cff; }",
    ".cur[data-action=\"drag\"] .cur-arrow { transform: scale(.9); }",
    "@keyframes vx-ripple { 0% { transform: scale(.35); opacity: .95; } 100% { transform: scale(1.7); opacity: 0; } }",
    "@keyframes vx-press { 0%, 100% { transform: scale(1); } 40% { transform: scale(.82); } }",
    "@keyframes vx-dot { 0%, 100% { opacity: .35; } 50% { opacity: 1; } }",
    "@keyframes vx-bob { 0%, 100% { translate: 0 -1px; } 50% { translate: 0 2px; } }",
    "@keyframes vx-breathe { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }",
    "@media (prefers-reduced-motion: no-preference) {",
    "  .cur.click .cur-ripple { animation: vx-ripple 650ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }",
    "  .cur.click .cur-arrow { animation: vx-press 260ms cubic-bezier(0.2, 0.8, 0.2, 1); }",
    "  .cur[data-action=\"hover\"] .cur-halo { animation: vx-breathe 1.2s ease-in-out infinite; }",
    "  .cur-typing i { animation: vx-dot 1s ease-in-out infinite; }",
    "  .cur-typing i:nth-child(2) { animation-delay: .15s; }",
    "  .cur-typing i:nth-child(3) { animation-delay: .3s; }",
    "  .cur[data-action=\"scroll\"] .cur-dir { animation: vx-bob .8s ease-in-out infinite; }",
    "}",
    "@media (prefers-reduced-motion: reduce) { .cur { transition: opacity 120ms linear; } .cur-typing i { opacity: .8; } }",
  ].join("\n") + "\n";

  // The outline and the bar: the same rules as the Chrome extension's overlay.ts (a glass capsule on an always-dark stage, capsule
  // buttons, soft red Stop), with the Vixi tokens inlined because a shadow root in someone else's page cannot load a stylesheet.
  var CSS = [
    ":host { all: initial;",
    "  --stage-bg: #0b0b10; --stage-fg: #f5f5f7; --muted: #a1a1aa; --logo-star: #ef4036; --danger: #ff6369; --danger-soft: rgb(255 99 105 / 0.16);",
    "  --hairline: rgb(255 255 255 / 0.1); --hover: rgb(255 255 255 / 0.07); --pressed: rgb(255 255 255 / 0.12);",
    "  --r-full: 999px; --h-sm: 28px;",
    "  --e-2: 0 0 0 1px var(--hairline), 0 12px 32px -8px rgb(0 0 0 / 0.7);",
    "  --glass: color-mix(in oklab, var(--stage-bg) 84%, transparent); --glass-blur: blur(24px) saturate(1.6);",
    "  --ease-out: cubic-bezier(0.2, 0.8, 0.2, 1); --ease-spring: cubic-bezier(0.34, 1.4, 0.64, 1); --t-1: 120ms; --t-2: 200ms; --t-3: 320ms; }",
    "* { box-sizing: border-box; }",
    "/* The red edge: a steady line, plus a soft glow layer that breathes (opacity only) while Vixi is acting. */",
    ".frame, .frame::after { position: fixed; inset: 0; pointer-events: none; }",
    ".frame { z-index: 2147483646; box-shadow: inset 0 0 0 3px var(--logo-star); transition: opacity var(--t-3) var(--ease-out); }",
    ".frame::after { content: \"\"; box-shadow: inset 0 0 28px 4px color-mix(in srgb, var(--logo-star) 40%, transparent); }",
    ".frame.idle { opacity: .45; }",
    ".frame.idle::after { opacity: 0; }",
    ".frame.takeover, .frame.stopped { opacity: 0; }",
    "@keyframes vx-rise { from { opacity: 0; transform: translate3d(0, 8px, 0); } }",
    "@keyframes vx-fade { from { opacity: 0; } }",
    ".dock { position: fixed; inset-inline: 0; bottom: 16px; display: flex; justify-content: center; z-index: 2147483647; pointer-events: none;",
    "  font: 500 13px/18px " + FONT + "; }",
    ".bar { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 8px 8px 8px 16px; max-width: min(92vw, 560px); white-space: nowrap;",
    "  background: var(--glass); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);",
    "  color: var(--stage-fg); border-radius: var(--r-full); box-shadow: var(--e-2); }",
    "/* An older Safari without glass or color-mix gets the solid stage colour, never a see-through bar. */",
    "@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) { .bar { background: var(--stage-bg); } }",
    "@supports not (color: color-mix(in oklab, red 50%, blue)) { .bar { background: var(--stage-bg); } .frame::after { box-shadow: inset 0 0 28px 4px rgba(239, 64, 54, .4); } }",
    "[dir=rtl] .bar { padding: 8px 16px 8px 8px; }",
    ".logo { width: 20px; height: 20px; flex: none; display: block; }",
    ".text { display: flex; flex-direction: column; min-width: 0; }",
    ".title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; }",
    ".note { font-size: 12px; line-height: 16px; font-weight: 400; color: var(--muted); overflow: hidden; text-overflow: ellipsis; }",
    ".btns { display: flex; gap: 4px; }",
    "button { all: unset; box-sizing: border-box; position: relative; cursor: pointer; pointer-events: auto; display: inline-flex; align-items: center; min-height: var(--h-sm);",
    "  padding: 0 12px; border-radius: var(--r-full); font-weight: 500; background: var(--hover); color: var(--stage-fg);",
    "  transition: background-color var(--t-1) ease, transform var(--t-2) var(--ease-spring); }",
    "/* A 44 px target on a 28 px capsule. */",
    "button::after { content: \"\"; position: absolute; inset: -8px -2px; }",
    "button:hover, button:focus-visible { background: var(--pressed); }",
    "button:active { transform: scale(0.96); transition-duration: 80ms; }",
    "button:focus-visible { outline: 2px solid var(--stage-fg); outline-offset: 1px; }",
    "button.danger { background: var(--danger-soft); color: var(--danger); }",
    "button.danger:hover, button.danger:focus-visible { background: color-mix(in oklab, var(--danger) 28%, transparent); }",
    ".locked button { pointer-events: none; }",
    "/* After a few quiet seconds the bar shrinks to the logo and Stop (Stop never leaves the page while Vixi has the tab);",
    "   hover or focus brings the words and Take over back. The small bar sits where the full bar's end is (--grow, set in",
    "   render), so Stop is in the same spot in both and never moves from under the pointer or a finger. */",
    ".dock.compact .bar { padding: 8px 8px 8px 12px; gap: 8px; pointer-events: auto; translate: var(--grow, 0px) 0; }",
    "[dir=rtl].dock.compact .bar { padding: 8px 12px 8px 8px; translate: calc(-1 * var(--grow, 0px)) 0; }",
    ".dock.compact .text, .dock.compact .btns > button:not(.danger) { display: none; }",
    ".dock.compact:hover .bar, .dock.compact:focus-within .bar { padding: 8px 8px 8px 16px; gap: 12px; translate: none; }",
    "[dir=rtl].dock.compact:hover .bar, [dir=rtl].dock.compact:focus-within .bar { padding: 8px 16px 8px 8px; translate: none; }",
    ".dock.compact:hover .text, .dock.compact:focus-within .text { display: flex; }",
    ".dock.compact:hover .btns > button, .dock.compact:focus-within .btns > button { display: inline-flex; }",
    ".dock.hidden, .frame.hidden { display: none; }",
    "@media (prefers-reduced-motion: no-preference) {",
    "  .frame.active::after { animation: vx-breathe 2.6s ease-in-out infinite; }",
    "  .bar { animation: vx-rise var(--t-3) var(--ease-out) both; }",
    "  .dock.compact:hover .text, .dock.compact:hover .btns > button:not(.danger), .dock.compact:focus-within .text, .dock.compact:focus-within .btns > button:not(.danger) { animation: vx-fade var(--t-2) var(--ease-out) both; }",
    "}",
    "@media (prefers-reduced-motion: reduce) { .frame, button { transition: none; } button:active { transform: none; } }",
  ].join("\n") + "\n" + CURSOR_CSS;

  var loc = pickLocale(navigator.language || (navigator.languages && navigator.languages[0]));
  function t(k, arg) {
    var s = (STRINGS[loc] && STRINGS[loc][k]) || STRINGS.en[k] || k;
    return String(s).replace("{0}", arg == null ? "" : arg);
  }
  function tc(k, arg) {
    var s = (CURSOR_STRINGS[loc] && CURSOR_STRINGS[loc][k]) || CURSOR_STRINGS.en[k] || "";
    return String(s).replace("{0}", function () { return arg == null ? "" : arg; });
  }

  // ---------------------------------------------------------------- the tab marker (document.title)
  var titleOn = false;
  var titleObs = null;
  var titleBusy = false;
  function strip(s) {
    s = String(s == null ? "" : s);
    while (s.indexOf(MARK) === 0) s = s.slice(MARK.length);
    return s;
  }
  function applyTitle() {
    if (!titleOn || titleBusy) return;
    var cur = document.title;
    if (cur.indexOf(MARK) === 0) return;
    titleBusy = true;
    try { document.title = MARK + cur; } catch (e) { /* ignore */ }
    titleBusy = false;
  }
  function markTitle(on) {
    if (on === titleOn) return;
    titleOn = on;
    if (on) {
      applyTitle();
      try {
        var el = document.querySelector("title");
        if (el && typeof MutationObserver === "function") {
          titleObs = new MutationObserver(function () { applyTitle(); });
          titleObs.observe(el, { childList: true, characterData: true, subtree: true });
        }
      } catch (e) { /* ignore */ }
    } else {
      if (titleObs) { try { titleObs.disconnect(); } catch (e) { /* ignore */ } titleObs = null; }
      titleBusy = true;
      try { document.title = strip(document.title); } catch (e) { /* ignore */ }
      titleBusy = false;
    }
  }

  // ---------------------------------------------------------------- the overlay
  var host = document.createElement("div");
  host.setAttribute("data-vixi-overlay", "");
  host.style.cssText = "all: initial; position: static; pointer-events: none;";
  var root = host.attachShadow({ mode: "closed" });
  try {
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
  } catch (e) {
    var st = document.createElement("style");
    st.textContent = CSS;
    root.appendChild(st);
  }

  // The outline and the pill stay off until the first "set": a cursor op alone (Vixi's own Chrome window) shows only the cursor.
  var frame = document.createElement("div");
  frame.className = "frame active off";
  frame.setAttribute("aria-hidden", "true");
  var dock = document.createElement("div");
  dock.className = "dock off";
  dock.setAttribute("role", "status");
  dock.setAttribute("dir", RTL[loc] ? "rtl" : "ltr");
  var bar = document.createElement("div");
  bar.className = "bar";
  var ns = "http://www.w3.org/2000/svg";
  var logo = document.createElementNS(ns, "svg");
  logo.setAttribute("viewBox", "0 0 416 416");
  logo.setAttribute("class", "logo");
  logo.setAttribute("aria-hidden", "true");
  var sq = document.createElementNS(ns, "path");
  sq.setAttribute("d", SQUARES);
  sq.setAttribute("fill", "#FFFFFF");
  var star = document.createElementNS(ns, "path");
  star.setAttribute("d", STAR);
  star.setAttribute("fill", "#EF4036");
  logo.appendChild(sq);
  logo.appendChild(star);
  var text = document.createElement("div");
  text.className = "text";
  var title = document.createElement("span");
  title.className = "title";
  var note = document.createElement("span");
  note.className = "note";
  text.appendChild(title);
  text.appendChild(note);
  var btns = document.createElement("div");
  btns.className = "btns";
  bar.appendChild(logo);
  bar.appendChild(text);
  bar.appendChild(btns);
  dock.appendChild(bar);
  root.appendChild(frame);
  root.appendChild(dock);

  // ---------------------------------------------------------------- the AI cursor
  var cur = (function () {
    var el = document.createElement("div");
    el.className = "cur";
    el.setAttribute("aria-hidden", "true");
    el.setAttribute("dir", RTL[loc] ? "rtl" : "ltr");
    var halo = document.createElement("span");
    halo.className = "cur-halo";
    var ripple = document.createElement("span");
    ripple.className = "cur-ripple";
    var arrow = document.createElementNS(ns, "svg");
    arrow.setAttribute("viewBox", "0 0 24 24");
    arrow.setAttribute("class", "cur-arrow");
    var defs = document.createElementNS(ns, "defs");
    var grad = document.createElementNS(ns, "linearGradient");
    var ga = { id: "vx-g", x1: "3", y1: "3", x2: "19", y2: "20", gradientUnits: "userSpaceOnUse" };
    for (var gk in ga) grad.setAttribute(gk, ga[gk]);
    [["0", "#00b8aa"], [".45", "#5b4ff5"], ["1", "#9d90ff"]].forEach(function (p) {
      var stop = document.createElementNS(ns, "stop");
      stop.setAttribute("offset", p[0]);
      stop.setAttribute("stop-color", p[1]);
      grad.appendChild(stop);
    });
    defs.appendChild(grad);
    var shape = document.createElementNS(ns, "path");
    shape.setAttribute("d", ARROW);
    shape.setAttribute("fill", "url(#vx-g)");
    shape.setAttribute("stroke", "#fff");
    shape.setAttribute("stroke-width", "1.8");
    shape.setAttribute("stroke-linejoin", "round");
    arrow.appendChild(defs);
    arrow.appendChild(shape);
    var tag = document.createElement("span");
    tag.className = "cur-tag";
    var dir = document.createElementNS(ns, "svg");
    dir.setAttribute("viewBox", "0 0 12 12");
    dir.setAttribute("class", "cur-dir");
    var chev = document.createElementNS(ns, "path");
    chev.setAttribute("d", "M2.5 4.5 6 8l3.5-3.5");
    chev.setAttribute("fill", "none");
    chev.setAttribute("stroke", "currentColor");
    chev.setAttribute("stroke-width", "1.8");
    chev.setAttribute("stroke-linecap", "round");
    chev.setAttribute("stroke-linejoin", "round");
    dir.appendChild(chev);
    var text = document.createElement("span");
    text.className = "cur-text";
    var typing = document.createElement("span");
    typing.className = "cur-typing";
    for (var di = 0; di < 3; di++) typing.appendChild(document.createElement("i"));
    tag.appendChild(dir);
    tag.appendChild(text);
    tag.appendChild(typing);
    el.appendChild(halo);
    el.appendChild(ripple);
    el.appendChild(arrow);
    el.appendChild(tag);
    root.appendChild(el);

    var cx = -1; // where the cursor is now (-1: it has not been shown yet)
    var cy = -1;
    var fade = null;
    var later = [];
    var statusKey = ""; // the status step in progress (its label), and since when: a long one says "Still working…"
    var statusSince = 0;
    var statusAt = 0;
    var statusMsg = null; // what to say again once an action is done and the cursor is back at rest
    function reduced() {
      try { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (e) { return false; }
    }
    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function vw() { return window.innerWidth || document.documentElement.clientWidth; }
    function vh() { return window.innerHeight || document.documentElement.clientHeight; }
    function place(x, y, ms) {
      el.style.setProperty("--dur", ms + "ms");
      el.style.transform = "translate3d(" + x + "px, " + y + "px, 0)";
      cx = x;
      cy = y;
    }
    // The resting spot: the bottom-right corner (clear of the bar on a narrow viewport).
    function rest() {
      var w = vw();
      return { x: Math.max(0, w - REST_INSET - ARROW_REACH), y: Math.max(0, vh() - REST_INSET - ARROW_REACH - (w < NARROW ? BAR_CLEAR : 0)) };
    }
    // At a target the label goes to the side with room: left of the cursor near the right edge, above it near the bottom.
    function flip(x, y) {
      var w = tag.offsetWidth;
      var h = tag.offsetHeight;
      el.setAttribute("data-h", x + 14 + w + 8 > vw() && x - 10 - w >= 4 ? "left" : "right");
      el.setAttribute("data-v", y + 20 + h + 8 > vh() && y - 14 - h >= 4 ? "up" : "down");
    }
    function wait(fn, ms) {
      if (ms <= 0) fn();
      else later.push(setTimeout(fn, ms));
    }
    function glideMs(x, y) {
      var dist = cx < 0 ? 0 : Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
      return reduced() || dist < 2 ? 0 : Math.round(clamp(260 + dist * 0.35, 260, 450));
    }
    function glide(x, y) {
      var ms = glideMs(x, y);
      place(x, y, ms);
      return ms;
    }
    function click() {
      el.classList.remove("click");
      void el.offsetWidth; // restart the ripple
      el.classList.add("click");
    }
    function label(m) {
      var raw = m.labelKey ? tc(m.labelKey, m.labelArg == null ? undefined : String(m.labelArg).slice(0, 80)) : String(m.label == null ? "" : m.label);
      return raw.trim().slice(0, 120);
    }
    function clear() {
      if (fade) clearTimeout(fade);
      fade = null;
      for (var i = 0; i < later.length; i++) clearTimeout(later[i]);
      later = [];
    }
    function hide() {
      clear();
      statusKey = "";
      statusMsg = null;
      el.classList.remove("on", "click");
    }
    function finite(n) { return typeof n === "number" && isFinite(n); }
    // Sits at rest in the corner with `m`'s words (a status), or "Working…" when nothing was said yet.
    function settle(m, ms) {
      var r = rest();
      el.setAttribute("data-rest", "");
      el.setAttribute("data-action", m && (m.action === "type" || m.action === "scroll") ? m.action : "move");
      if (m && m.dir) el.setAttribute("data-dir", m.dir);
      else el.removeAttribute("data-dir");
      text.textContent = m ? label(m) : tc("working");
      place(r.x, r.y, ms);
    }
    function show(m) {
      var W = vw();
      var H = vh();
      var action = m.action || "move";
      // Only a mouse action moves the cursor to a target; looking, scrolling, typing and keys are a status at rest.
      var pointer = (POINTER[action] || action === "move") && finite(m.x) && finite(m.y);
      clear();
      el.classList.remove("click");
      if (!el.classList.contains("on")) {
        // First appearance (or back after fading out): at rest in the corner, then it glides from there.
        var r0 = rest();
        el.setAttribute("data-rest", "");
        place(r0.x, r0.y, 0);
        void el.offsetWidth;
        el.classList.add("on");
      }
      if (!pointer) {
        var now = Date.now();
        var key = (m.labelKey || "") + "|" + (m.labelArg == null ? "" : m.labelArg) + "|" + (m.label == null ? "" : m.label);
        if (key !== statusKey || now - statusAt > STATUS_GAP) { statusKey = key; statusSince = now; }
        statusAt = now;
        statusMsg = m;
        var longRun = m.labelKey !== "waiting" && m.labelKey !== "stillWorking";
        var say = function (still) { settle(still ? { action: m.action, dir: m.dir, labelKey: "stillWorking" } : m, 0); };
        var r1 = rest();
        var ms0 = glideMs(r1.x, r1.y);
        settle(m, ms0);
        if (longRun && now - statusSince >= STILL_MS) say(true);
        else if (longRun) wait(function () { say(true); }, STILL_MS - (now - statusSince));
        fade = setTimeout(hide, ms0 + FADE_MS);
        return ms0;
      }
      var x = clamp(m.x, 0, Math.max(0, W - 2));
      var y = clamp(m.y, 0, Math.max(0, H - 2));
      el.removeAttribute("data-rest");
      text.textContent = label(m);
      el.setAttribute("data-action", action);
      if (m.dir) el.setAttribute("data-dir", m.dir);
      else el.removeAttribute("data-dir");
      el.setAttribute("data-btn", action === "rightclick" ? "right" : "left");
      var total = glide(x, y);
      flip(x, y);
      if (action === "click" || action === "dblclick" || action === "rightclick") wait(click, total);
      if (action === "dblclick") wait(click, total + (reduced() ? 0 : 170));
      if (action === "drag" && m.to && finite(m.to.x) && finite(m.to.y)) {
        var to = m.to;
        var hold = reduced() ? 0 : 140;
        wait(function () { glide(clamp(to.x, 0, Math.max(0, W - 2)), clamp(to.y, 0, Math.max(0, H - 2))); }, total + hold);
        var d2 = reduced() ? 0 : Math.round(clamp(260 + Math.sqrt((to.x - x) * (to.x - x) + (to.y - y) * (to.y - y)) * 0.35, 260, 450));
        total += hold + d2;
      }
      // Then back to rest in the corner (with the status it had before, or "Working…"), and fade a few quiet seconds later.
      var back = total + (reduced() ? 0 : BACK_MS) + (action === "dblclick" && !reduced() ? 170 : 0);
      wait(function () {
        var r2 = rest();
        var ms2 = glideMs(r2.x, r2.y);
        el.classList.remove("click");
        settle(statusMsg, ms2);
        fade = setTimeout(hide, ms2 + FADE_MS);
      }, back);
      return total;
    }
    window.addEventListener("resize", function () { if (el.hasAttribute("data-rest") && el.classList.contains("on")) { var r = rest(); place(r.x, r.y, 0); } });
    return { el: el, show: show, hide: hide };
  })();

  var state = "active";
  var compactTimer = null;
  var mounted = false;
  var ctl = g.__vixiCtl && typeof g.__vixiCtl === "object" ? g.__vixiCtl : { state: "active", n: 0, at: 0 };
  try {
    Object.defineProperty(g, "__vixiCtl", { value: ctl, configurable: true, enumerable: false, writable: false });
  } catch (e) { g.__vixiCtl = ctl; }

  // The user's choice on the pill. The node reads window.__vixiCtl.state and applies it on its side.
  function choose(action) {
    ctl.n++;
    ctl.at = Date.now();
    if (action === "takeover") ctl.state = "takeover";
    else if (action === "stop") ctl.state = "stopped";
    else if (action === "handback") ctl.state = "active";
    else if (action === "dismiss") ctl.state = "dismissed";
    if (ctl.state === "dismissed") {
      api.apply({ op: "remove" });
      return;
    }
    api.apply({ op: "set", state: ctl.state === "active" ? "active" : ctl.state === "takeover" ? "takeover" : "stopped", user: true });
  }

  function button(label, action, cls) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      choose(action);
    });
    return b;
  }

  function mount() {
    if (mounted && host.isConnected) return;
    (document.documentElement || document).appendChild(host);
    mounted = true;
  }

  function render(m) {
    state = m.state || state;
    frame.className = "frame " + state;
    dock.classList.remove("off");
    // The user has the tab, or Vixi is waiting: the cursor goes away with the activity.
    if (state !== "active") cur.hide();
    btns.textContent = "";
    if (state === "active" || state === "idle") {
      title.textContent = t("using");
      btns.appendChild(button(t("takeover"), "takeover"));
      btns.appendChild(button(t("stop"), "stop", "danger"));
    } else if (state === "takeover") {
      title.textContent = t("control");
      btns.appendChild(button(t("handback"), "handback"));
    } else {
      title.textContent = t("stopped");
      btns.appendChild(button(t("resume"), "handback"));
      btns.appendChild(button(t("dismiss"), "dismiss"));
    }
    var n = m.noteKey ? t(m.noteKey, m.noteArg) : m.note || "";
    note.textContent = n;
    note.style.display = n ? "" : "none";
    dock.setAttribute("aria-label", title.textContent);
    // After a few quiet seconds the bar shrinks to the logo and Stop (hover or focus brings the rest back).
    if (compactTimer) clearTimeout(compactTimer);
    dock.classList.remove("compact");
    // How far the small bar sits from the middle so that its Stop is exactly where the full bar's Stop is. Measured on the full
    // bar (after "compact" is off); what cannot be measured (the bar is hidden for a screenshot) keeps the last value.
    var stop = btns.querySelector("button.danger");
    var full = bar.getBoundingClientRect().width;
    var small = stop ? 12 + 20 + 8 + stop.getBoundingClientRect().width + 8 : 0;
    if (full && small) dock.style.setProperty("--grow", Math.max(0, (full - small) / 2) + "px");
    if (state === "idle") dock.classList.add("compact");
    else if (state === "active") compactTimer = setTimeout(function () { dock.classList.add("compact"); }, 9000);
  }

  var api = {
    version: VERSION,
    strip: strip,
    apply: function (m) {
      switch (m.op) {
        case "set":
          // The pill's state (window.__vixiCtl) is the user's; the node never overrides a choice the user made there. It can only
          // settle it (`ack`: the node saw a Stop lapse or took the tab back) and report idle / active.
          if (m.ack) ctl.state = m.ack;
          if (!m.user) {
            if (ctl.state === "takeover" || ctl.state === "stopped") {
              if (m.state === "active" || m.state === "idle") m = { op: "set", state: ctl.state === "takeover" ? "takeover" : "stopped", noteKey: m.noteKey, noteArg: m.noteArg, note: m.note };
            } else if (m.state === "takeover" || m.state === "stopped") {
              m = { op: "set", state: "active", noteKey: m.noteKey, noteArg: m.noteArg, note: m.note }; // the user already handed back / continued
            }
          }
          mount();
          render(m);
          markTitle(true);
          break;
        case "ack":
          // The node has seen the user's choice (and, for a hand back, taken the tab again).
          if (m.state) ctl.state = m.state;
          break;
        case "hide":
          frame.classList.add("hidden");
          dock.classList.add("hidden");
          cur.el.classList.add("hidden");
          break;
        case "show":
          frame.classList.remove("hidden");
          dock.classList.remove("hidden");
          cur.el.classList.remove("hidden");
          break;
        case "interactive":
          dock.classList.toggle("locked", m.interactive === false);
          break;
        case "cursor":
          // Not while the user has the tab or Vixi was stopped.
          if (state === "takeover" || state === "stopped" || ctl.state === "takeover" || ctl.state === "stopped") return { ms: 0 };
          mount();
          return { ms: cur.show(m) };
        case "cursor-hide":
          cur.hide();
          break;
        case "remove":
          if (compactTimer) clearTimeout(compactTimer);
          cur.hide();
          markTitle(false);
          host.remove();
          mounted = false;
          break;
      }
    },
  };

  try {
    Object.defineProperty(g, "__vixiOverlay", { value: api, configurable: true, enumerable: false, writable: false });
  } catch (e) { g.__vixiOverlay = api; }
  return "installed";
})();
