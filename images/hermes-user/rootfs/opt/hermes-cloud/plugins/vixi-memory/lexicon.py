"""Common task words of other languages -> English search terms, for the skill and memory search (textsearch.py).

The skill tree is written in English; the model usually searches in English too, but a raw user request in another
language (or a model that copies the user's words) still has to land on the right leaf. This maps the everyday
words people use for the things Vixi does (remind, pay, refund, file, computer, browser, study...) in Spanish, French,
German, Portuguese, Italian, Persian, Arabic, Turkish, Russian, Chinese, Japanese and Hindi. Written from general
language knowledge, not from any test set. Format per line: ``foreign forms (| separated) > english terms``.
Multi-word forms are matched as phrases; Chinese/Japanese forms as substrings; other non-Latin forms also match as
word prefixes (Persian/Arabic/Russian/Turkish/Hindi suffixes).
"""
from __future__ import annotations

_TABLE = r"""
# ---------------------------------------------------------------- Spanish
recuérdame|recuerdame|recordatorio|recordar|recuerda|avísame|avisame > remind reminder
cada día|todos los días|cada semana|cada lunes|diario|semanal > every recurring schedule
programa|programar|agenda|agendar > schedule
pagar|pago|paga|compra|comprar|cómprame > pay payment buy
reembolso|reembolsar|devolver|devolución|devolucion > refund return
descuento|rebaja|rebajas|oferta|cupón|cupon > discount sale
pedido|pedidos > order
producto|productos|precio|precios > product price
inventario|existencias|stock > inventory stock
cliente|clientes > customer
envío|envio|enviar|envía|envia|mandar|manda > send ship
seguimiento|rastreo > tracking
vuelo|vuelos|avión|avion|billete de avión|boleto > flight
reservar|reserva > book
correo|correos|email > email mail
calendario|reunión|reunion|cita|evento > calendar meeting event
archivo|archivos|fichero|documento|documentos > file document
hoja de cálculo|hoja de calculo|excel > spreadsheet excel
gráfico|grafica|gráfica > chart
presentación|diapositivas > presentation slides
imagen|foto|fotos|imágenes > image photo
convertir|convierte > convert
adjunto|adjuntar > attachment
compartir|comparte > share
descargar|descarga > download
mensaje|mensajes|escribe a|chat > message chat
ordenador|computadora|portátil|portatil|mi mac > computer mac laptop
aplicación|aplicacion|app > app
abre|abrir|haz clic|clic > open click
pantalla|ventana > screen window
navegador|página web|sitio web|web > browser website
iniciar sesión|inicia sesión|contraseña|clave > login sign password
buscar|busca|investiga|investigar > search research
música|musica|canción|cancion|reproduce|pon > music song play
nota|notas|apuntes > notes
tarea|tareas|pendientes > task todo homework
error|falla|no funciona|arregla|arreglar > error fix broken failed
recuerda que|acuérdate|memoriza|olvida|olvidar > remember memory forget
habilidad|habilidades > skill
explica|explícame|explicame|explicar > explain
examen|prueba|exámenes > exam test
cuestionario|preguntas > quiz
tarjetas|fichas > flashcards
estudiar|estudio|estudia > study
pista|pistas > hint
calificar|califica|corregir|nota de > grade
rúbrica|rubrica > rubric
alumno|alumnos|estudiante|estudiantes > student
profesor|maestro|maestra|docente > teacher
clase|lección|leccion|plan de clase > class lesson
empresa|compañía|equipo > company team
traducir|traducción|idioma > translate language
ventas|informe|reporte|ingresos > sales report revenue
conectar|cuenta|cuentas > connect account
factura|facturas|contabilidad > invoice accounting
carpeta|subir > folder upload
código|programa|script > code
quién te hizo|qué modelo|quién eres > who made model vixi

# ---------------------------------------------------------------- French
rappelle-moi|rappelle|rappel|rappeler|préviens-moi > remind reminder
chaque jour|tous les jours|chaque semaine|chaque lundi|quotidien|hebdomadaire > every recurring schedule
programmer|planifier > schedule
payer|paiement|paie|acheter|achète|achat > pay payment buy
remboursement|rembourser|retour > refund return
réduction|remise|promo|promotion|soldes|code promo > discount sale
commande|commandes > order
produit|produits|prix|tarif > product price
inventaire|stock|stocks > inventory stock
client|clients|cliente > customer
envoyer|envoie|expédier|expédition|livraison > send ship shipping
suivi|numéro de suivi > tracking
vol|vols|billet d'avion|avion > flight
réserver|réservation > book
courriel|mail|e-mail|mails > email mail
calendrier|agenda|réunion|rendez-vous|événement > calendar meeting event
fichier|fichiers|document|documents > file document
tableur|feuille de calcul > spreadsheet excel
graphique|diagramme > chart
diaporama|présentation > presentation slides
image|photo|photos > image photo
convertir|convertis > convert
pièce jointe|joint > attachment
partager|partage > share
télécharger|télécharge > download
message|messages|écris à > message chat
ordinateur|portable|mon mac|pc > computer mac laptop
application|appli > app
ouvre|ouvrir|clique|cliquer > open click
écran|fenêtre > screen window
navigateur|site web|page web|site > browser website
connexion|se connecter|mot de passe|identifiant > login sign password
cherche|chercher|rechercher|recherche > search research
musique|chanson|joue|mets de la musique > music song play
note|notes > notes
tâche|tâches|devoirs > task todo homework
erreur|marche pas|ne fonctionne pas|répare|réparer|bug > error fix broken failed
souviens-toi|retiens|mémorise|oublie|oublier|mémoire > remember memory forget
compétence|compétences > skill
explique|expliquer|explique-moi > explain
examen|contrôle|partiel > exam test
quiz|questionnaire > quiz
fiches|cartes mémoire > flashcards
réviser|révision|étudier > study revise
indice|indices > hint
noter|corriger|correction|évaluer > grade
grille|barème > rubric
élève|élèves|étudiant|étudiants > student
professeur|prof|enseignant > teacher
classe|cours|leçon > class lesson
entreprise|société|équipe|collègue > company team
traduire|traduction|langue > translate language
ventes|rapport|chiffre d'affaires > sales report revenue
connecter|compte|comptes > connect account
facture|factures|comptabilité > invoice accounting
dossier|téléverser > folder upload
code|script|programmer > code
qui t'a créé|quel modèle|qui es-tu > who made model vixi

# ---------------------------------------------------------------- German
erinnere|erinnerung|erinnern|erinner > remind reminder
jeden tag|täglich|jede woche|wöchentlich|jeden montag > every recurring schedule
planen|einplanen > schedule
bezahlen|zahlung|zahle|kaufen|kauf|kaufe > pay payment buy
rückerstattung|erstatten|zurückerstatten|rücksendung|retoure > refund return
rabatt|rabattcode|gutschein|angebot|sale > discount sale
bestellung|bestellungen > order
produkt|produkte|preis|preise > product price
lager|lagerbestand|bestand|vorrat > inventory stock
kunde|kunden|kundin > customer
senden|schicke|schick|versand|versenden > send ship shipping
sendungsverfolgung|tracking > tracking
flug|flüge|flugticket > flight
buchen|buchung > book
e-mail|mail|mails|emails > email mail
kalender|termin|besprechung|meeting > calendar meeting event
datei|dateien|dokument|dokumente > file document
tabelle|tabellenkalkulation > spreadsheet excel
diagramm|grafik > chart
präsentation|folien > presentation slides
bild|bilder|foto|fotos > image photo
konvertieren|umwandeln|wandle > convert
anhang|angehängt > attachment
teilen|teile > share
herunterladen|download > download
nachricht|nachrichten|schreib > message chat
computer|rechner|laptop|mein mac > computer mac laptop
anwendung|programm > app
öffne|öffnen|klicke|klicken > open click
bildschirm|fenster > screen window
browser|webseite|website|seite > browser website
anmelden|einloggen|passwort|kennwort > login sign password
suche|suchen|recherchiere|recherche > search research
musik|lied|song|spiel > music song play
notiz|notizen > notes
aufgabe|aufgaben|hausaufgaben > task todo homework
fehler|funktioniert nicht|kaputt|reparieren|beheben > error fix broken failed
merk dir|merke|vergiss|vergessen|gedächtnis > remember memory forget
fähigkeit|fähigkeiten > skill
erkläre|erklär|erklären > explain
prüfung|klausur|test > exam test
quiz > quiz
karteikarten|lernkarten > flashcards
lernen|lerne > study
hinweis|tipp > hint
benoten|bewerten|korrigieren > grade
bewertungsraster|rubrik > rubric
schüler|schülerin|student|studenten > student
lehrer|lehrerin > teacher
klasse|unterricht|stunde > class lesson
firma|unternehmen|team|kollege > company team
übersetzen|übersetzung|sprache > translate language
umsatz|verkäufe|bericht > sales report revenue
verbinden|konto|konten > connect account
rechnung|rechnungen|buchhaltung > invoice accounting
ordner|hochladen > folder upload
code|skript|programmieren > code
wer hat dich gemacht|welches modell|wer bist du > who made model vixi

# ---------------------------------------------------------------- Portuguese
lembre-me|me lembre|lembre|lembrete|lembrar|lembra > remind reminder
todo dia|todos os dias|toda semana|toda segunda|diariamente|semanal > every recurring schedule
agendar|programar > schedule
pagar|pagamento|comprar|compra > pay payment buy
reembolso|reembolsar|devolução|devolucao|estorno > refund return
desconto|promoção|promocao|liquidação|cupom > discount sale
pedido|pedidos|encomenda > order
produto|produtos|preço|preco|preços > product price
estoque|inventário > inventory stock
cliente|clientes > customer
enviar|envie|manda|mandar|envio|frete > send ship shipping
rastreamento|rastreio > tracking
voo|voos|passagem aérea|passagem > flight
reservar|reserva > book
e-mail|email|correio|emails > email mail
calendário|calendario|reunião|reuniao|compromisso|evento > calendar meeting event
arquivo|arquivos|documento|documentos > file document
planilha|planilhas > spreadsheet excel
gráfico|grafico > chart
apresentação|slides > presentation slides
imagem|foto|fotos > image photo
converter|converta > convert
anexo|anexar > attachment
compartilhar|compartilhe > share
baixar|baixe > download
mensagem|mensagens > message chat
computador|notebook|meu mac > computer mac laptop
aplicativo|programa > app
abra|abrir|clique|clicar > open click
tela|janela > screen window
navegador|site|página > browser website
entrar|login|senha > login sign password
pesquisar|pesquise|procurar|procure|pesquisa > search research
música|musica|canção|toca|tocar > music song play
nota|notas|anotações > notes
tarefa|tarefas|lição de casa > task todo homework
erro|não funciona|nao funciona|consertar|conserte|corrigir > error fix broken failed
lembre que|memorize|esqueça|esquecer|memória > remember memory forget
habilidade|habilidades > skill
explique|explicar|explica > explain
prova|exame|provas > exam test
questionário|quiz > quiz
cartões|flashcards > flashcards
estudar|estudo|revisar > study
dica|dicas > hint
corrigir provas|avaliar|dar nota > grade
rubrica > rubric
aluno|alunos|estudante > student
professor|professora > teacher
turma|aula|plano de aula > class lesson
empresa|equipe|colega > company team
traduzir|tradução|idioma > translate language
vendas|relatório|relatorio|faturamento > sales report revenue
conectar|conta|contas > connect account
fatura|faturas|nota fiscal|contabilidade > invoice accounting
pasta|enviar arquivo > folder upload
código|codigo|script > code
quem te criou|qual modelo|quem é você > who made model vixi

# ---------------------------------------------------------------- Italian
ricordami|promemoria|ricordare|ricorda > remind reminder
ogni giorno|tutti i giorni|ogni settimana|ogni lunedì > every recurring schedule
programmare|pianificare > schedule
pagare|pagamento|comprare|compra|acquista|acquisto > pay payment buy
rimborso|rimborsare|reso > refund return
sconto|saldi|offerta|coupon > discount sale
ordine|ordini > order
prodotto|prodotti|prezzo|prezzi > product price
magazzino|scorte|inventario|giacenza > inventory stock
cliente|clienti > customer
inviare|invia|manda|spedire|spedizione > send ship shipping
tracciamento|tracking > tracking
volo|voli|biglietto aereo > flight
prenotare|prenota|prenotazione > book
posta|mail|email > email mail
calendario|riunione|appuntamento|evento > calendar meeting event
file|documento|documenti > file document
foglio di calcolo|foglio excel > spreadsheet excel
grafico > chart
presentazione|diapositive > presentation slides
immagine|foto > image photo
convertire|converti > convert
allegato|allegati > attachment
condividere|condividi > share
scaricare|scarica > download
messaggio|messaggi|scrivi a > message chat
computer|portatile|il mio mac > computer mac laptop
applicazione|app > app
apri|aprire|clicca|cliccare > open click
schermo|finestra > screen window
browser|sito|pagina web > browser website
accedere|accesso|password > login sign password
cerca|cercare|ricerca > search research
musica|canzone|suona|metti > music song play
nota|note|appunti > notes
compito|compiti|attività > task todo homework
errore|non funziona|sistema|aggiusta|riparare > error fix broken failed
ricordati|memorizza|dimentica|dimenticare|memoria > remember memory forget
abilità|competenza > skill
spiega|spiegami|spiegare > explain
esame|verifica|compito in classe > exam test
quiz > quiz
schede|flashcard > flashcards
studiare|studio|ripassare > study
suggerimento|indizio > hint
valutare|correggere|voto > grade
griglia|rubrica di valutazione > rubric
studente|studenti|alunno|alunni > student
insegnante|professore|professoressa > teacher
classe|lezione > class lesson
azienda|squadra|collega > company team
tradurre|traduzione|lingua > translate language
vendite|rapporto|fatturato > sales report revenue
collegare|account > connect account
fattura|fatture|contabilità > invoice accounting
cartella|caricare > folder upload
codice|script > code
chi ti ha creato|quale modello|chi sei > who made model vixi

# ---------------------------------------------------------------- Persian (Farsi)
یادآوری|یادم بنداز|یادآور|یادم > remind reminder
هر روز|هر هفته|هر دوشنبه|روزانه|هفتگی > every recurring schedule
برنامه ریزی|زمانبندی|زمان‌بندی > schedule
پرداخت|بپرداز|خرید|بخر|پول > pay payment buy
بازپرداخت|برگرداندن پول|مرجوع|استرداد > refund return
تخفیف|حراج|کد تخفیف > discount sale
سفارش|سفارشها|سفارش‌ها > order
محصول|محصولات|قیمت > product price
موجودی|انبار > inventory stock
مشتری|مشتریان > customer
بفرست|ارسال|فرستادن|بفرستم > send ship
پیگیری|رهگیری > tracking
پرواز|بلیط هواپیما|بلیط > flight
رزرو > book
ایمیل|نامه|جیمیل > email mail
تقویم|جلسه|قرار|رویداد > calendar meeting event
فایل|پرونده|سند|اسناد > file document
اکسل|صفحه گسترده > spreadsheet excel
نمودار > chart
ارائه|اسلاید|پاورپوینت > presentation slides
عکس|تصویر|عکسها > image photo
تبدیل > convert
پیوست > attachment
اشتراک|به اشتراک بگذار > share
دانلود > download
پیام|پیامک|چت > message chat
کامپیوتر|رایانه|لپ تاپ|لپتاپ|مک > computer mac laptop
برنامه|اپلیکیشن|اپ > app
باز کن|بازکن|کلیک > open click
صفحه|پنجره > screen window
مرورگر|سایت|وبسایت|کروم > browser website chrome
ورود|رمز عبور|پسورد|رمز > login sign password
جستجو|جست و جو|بگرد|تحقیق > search research
موزیک|موسیقی|آهنگ|پخش > music song play
یادداشت > notes
تکلیف|تکالیف|کار|کارها > task todo homework
خطا|ارور|کار نمیکند|کار نمی‌کند|درست کن|خراب > error fix broken failed
به خاطر بسپار|یادت باشه|حافظه|فراموش کن|فراموش > remember memory forget
مهارت > skill
توضیح بده|توضیح > explain
امتحان|آزمون > exam test
کوییز|سوال > quiz
فلش کارت > flashcards
درس بخونم|مطالعه|درس > study lesson
راهنمایی|سرنخ > hint
نمره|تصحیح > grade
روبریک|معیار نمره > rubric
دانش آموز|دانش‌آموز|دانشجو|شاگرد > student
معلم|استاد > teacher
کلاس > class
شرکت|تیم|همکار > company team
ترجمه|زبان > translate language
فروش|گزارش|درآمد > sales report revenue
وصل|اتصال|حساب > connect account
فاکتور|صورتحساب|حسابداری > invoice accounting
پوشه|آپلود > folder upload
کد|اسکریپت|برنامه نویسی > code
کی تو رو ساخته|چه مدلی|تو کی هستی > who made model vixi
واتساپ > whatsapp
تلگرام > telegram

# ---------------------------------------------------------------- Arabic
ذكرني|تذكير|تذكرني|ذكّرني > remind reminder
كل يوم|يوميا|كل اسبوع|اسبوعيا > every recurring schedule
جدولة|جدول > schedule
ادفع|دفع|الدفع|اشتري|شراء|اشترِ > pay payment buy
استرداد|استرجاع|ارجاع|إرجاع > refund return
خصم|تخفيض|تخفيضات|عرض|كوبون > discount sale
طلب|الطلب|طلبات|الطلبات > order
منتج|منتجات|المنتجات|سعر|الاسعار > product price
مخزون|المخزون > inventory stock
عميل|عملاء|العملاء|زبون > customer
ارسل|أرسل|إرسال|ارسال|شحن > send ship
تتبع > tracking
رحلة|رحلات|طيران|تذكرة طيران > flight
احجز|حجز > book
بريد|ايميل|البريد > email mail
تقويم|اجتماع|موعد|حدث > calendar meeting event
ملف|ملفات|مستند|مستندات > file document
جدول بيانات|اكسل > spreadsheet excel
رسم بياني|مخطط > chart
عرض تقديمي|شرائح > presentation slides
صورة|صور > image photo
تحويل|حول > convert
مرفق|مرفقات > attachment
مشاركة|شارك > share
تنزيل|تحميل > download
رسالة|رسائل|محادثة > message chat
كمبيوتر|حاسوب|لابتوب|ماك > computer mac laptop
تطبيق|برنامج > app
افتح|فتح|انقر|اضغط > open click
شاشة|نافذة > screen window
متصفح|موقع|صفحة > browser website
تسجيل الدخول|كلمة المرور|كلمة السر > login sign password
ابحث|بحث > search research
موسيقى|اغنية|أغنية|شغل > music song play
ملاحظة|ملاحظات > notes
مهمة|مهام|واجب|واجبات > task todo homework
خطأ|لا يعمل|اصلح|أصلح|إصلاح|مشكلة > error fix broken failed
تذكر|احفظ|انسى|ذاكرة > remember memory forget
مهارة|مهارات > skill
اشرح|شرح > explain
امتحان|اختبار > exam test
مسابقة|اسئلة > quiz
بطاقات > flashcards
ادرس|دراسة|مراجعة > study
تلميح > hint
صحح|تصحيح|درجات > grade
معايير التقييم > rubric
طالب|طلاب|تلميذ > student
معلم|مدرس|استاذ > teacher
فصل|حصة|درس > class lesson
شركة|فريق|زميل > company team
ترجم|ترجمة|لغة > translate language
مبيعات|تقرير|ايرادات > sales report revenue
ربط|حساب|حسابات > connect account
فاتورة|فواتير|محاسبة > invoice accounting
مجلد|رفع > folder upload
كود|برمجة > code
من صنعك|اي نموذج|من انت > who made model vixi
واتساب > whatsapp

# ---------------------------------------------------------------- Turkish
hatırlat|hatirlat|hatırlatıcı|hatırlatma > remind reminder
her gün|her gun|her hafta|her pazartesi|günlük|haftalık > every recurring schedule
planla|zamanla > schedule
öde|ödeme|odeme|satın al|satin al|satın > pay payment buy
iade|geri ödeme|para iadesi > refund return
indirim|kampanya|kupon|kod > discount sale
sipariş|siparis|siparişler > order
ürün|urun|ürünler|fiyat|fiyatlar > product price
stok|envanter > inventory stock
müşteri|musteri|müşteriler > customer
gönder|gonder|gönderi|kargo > send ship shipping
takip > tracking
uçuş|ucus|uçak bileti|bilet > flight
rezervasyon|ayırt > book
e-posta|eposta|mail > email mail
takvim|toplantı|randevu|etkinlik > calendar meeting event
dosya|dosyalar|belge|belgeler > file document
elektronik tablo|excel > spreadsheet excel
grafik > chart
sunum|slayt > presentation slides
resim|fotoğraf|foto|görsel > image photo
dönüştür|donustur > convert
ek|ekli > attachment
paylaş|paylas > share
indir > download
mesaj|mesajlar|sohbet > message chat
bilgisayar|dizüstü|laptop|mac'im > computer mac laptop
uygulama|program > app
aç|tıkla|tikla > open click
ekran|pencere > screen window
tarayıcı|tarayici|site|web sitesi > browser website
giriş|giris|şifre|sifre|parola > login sign password
ara|araştır|arastir|araştırma > search research
müzik|muzik|şarkı|sarki|çal > music song play
not|notlar > notes
görev|gorev|ödev|odev > task todo homework
hata|çalışmıyor|calismiyor|düzelt|duzelt|bozuk > error fix broken failed
hatırla|unutma|unut|hafıza|bellek > remember memory forget
beceri|yetenek > skill
açıkla|acikla|anlat > explain
sınav|sinav|test > exam test
quiz|soru > quiz
bilgi kartları|kartlar > flashcards
çalış|çalışmak|ders çalış > study
ipucu > hint
notlandır|puanla|değerlendir > grade
rubrik|değerlendirme ölçeği > rubric
öğrenci|ogrenci|öğrenciler > student
öğretmen|ogretmen|hoca > teacher
sınıf|sinif|ders > class lesson
şirket|sirket|ekip|takım > company team
çevir|cevir|çeviri|dil > translate language
satış|satis|rapor|gelir > sales report revenue
bağla|bagla|hesap|hesabım > connect account
fatura|faturalar|muhasebe > invoice accounting
klasör|yükle > folder upload
kod|betik > code
seni kim yaptı|hangi model|sen kimsin > who made model vixi

# ---------------------------------------------------------------- Russian
напомни|напоминание|напомнить > remind reminder
каждый день|ежедневно|каждую неделю|еженедельно|каждый понедельник > every recurring schedule
запланируй|расписание > schedule
оплати|оплата|заплати|платеж|платёж|купи|купить|покупка > pay payment buy
возврат|вернуть деньги|верни деньги > refund return
скидка|скидки|распродажа|промокод|акция > discount sale
заказ|заказы > order
товар|товары|продукт|цена|цены > product price
остатки|склад|запасы > inventory stock
клиент|клиенты|покупател > customer
отправь|отправить|отправка|доставка|пошли > send ship shipping
отслеживание|трек > tracking
рейс|перелет|перелёт|авиабилет|билеты на самолет > flight
забронируй|бронирование|бронь > book
почта|письмо|письма|имейл > email mail
календарь|встреча|встречу|событие > calendar meeting event
файл|файлы|документ|документы > file document
таблица|таблицу|эксель > spreadsheet excel
график|диаграмма > chart
презентация|презентацию|слайды > presentation slides
картинка|фото|изображение|фотографи > image photo
конвертируй|преобразуй|конвертировать > convert
вложение|прикрепленный > attachment
поделись|поделиться > share
скачай|скачать|загрузи > download
сообщение|сообщения|напиши|чат > message chat
компьютер|ноутбук|мак > computer mac laptop
приложение|программа|программу > app
открой|открыть|нажми|кликни > open click
экран|окно > screen window
браузер|сайт|страница > browser website
войти|вход|логин|пароль > login sign password
найди|поиск|найти|поищи|исследуй > search research
музыка|музыку|песня|песню|включи > music song play
заметка|заметки > notes
задача|задачи|домашнее задание|домашка > task todo homework
ошибка|не работает|почини|исправь|сломал > error fix broken failed
запомни|помни|забудь|память > remember memory forget
навык|навыки > skill
объясни|объяснить > explain
экзамен|контрольная|тест > exam test
викторина|вопросы > quiz
карточки > flashcards
учить|учеба|учёба|подготовиться > study
подсказка|подсказку > hint
оценить|проверить работы|оценки|поставь оценки > grade
критерии оценивания|рубрика > rubric
ученик|ученики|студент|студенты > student
учитель|преподаватель > teacher
класс|урок > class lesson
компания|команда|коллега > company team
переведи|перевод|язык > translate language
продажи|продаж|отчет|отчёт|выручка > sales report revenue
подключи|подключить|аккаунт|учетная запись > connect account
счет|счёт|счета|бухгалтерия|инвойс > invoice accounting
папка|папку|загрузить > folder upload
код|скрипт|программирование > code
кто тебя создал|какая модель|кто ты > who made model vixi

# ---------------------------------------------------------------- Chinese
提醒|提醒我|记得提醒 > remind reminder
每天|每周|每个星期|每星期|定期 > every recurring schedule
安排|日程|计划 > schedule
付款|支付|付钱|买|购买|下单 > pay payment buy
退款|退货|退钱 > refund return
折扣|打折|促销|优惠|优惠券 > discount sale
订单 > order
产品|商品|价格 > product price
库存|存货 > inventory stock
客户|顾客 > customer
发送|发给|寄|发货|运送|物流 > send ship shipping
跟踪|追踪|快递单号 > tracking
航班|机票|飞机 > flight
预订|预定|订票 > book
邮件|电子邮件|邮箱 > email mail
日历|会议|约会|活动 > calendar meeting event
文件|文档 > file document
表格|电子表格|excel > spreadsheet excel
图表 > chart
演示文稿|幻灯片|ppt > presentation slides
图片|照片|图像 > image photo
转换|转成 > convert
附件 > attachment
分享|共享 > share
下载 > download
消息|信息|聊天 > message chat
电脑|笔记本|我的mac|计算机 > computer mac laptop
应用|软件|程序 > app
打开|点击 > open click
屏幕|窗口 > screen window
浏览器|网站|网页 > browser website
登录|密码|登陆 > login sign password
搜索|查找|查一下|研究 > search research
音乐|歌|播放 > music song play
笔记 > notes
任务|待办|作业 > task todo homework
错误|报错|不能用|修复|坏了|失败 > error fix broken failed
记住|记忆|忘记|忘掉 > remember memory forget
技能 > skill
解释|讲解|讲一下 > explain
考试|测试|测验 > exam test
小测验|问答 > quiz
闪卡|抽认卡|卡片 > flashcards
学习|复习 > study
提示 > hint
批改|打分|评分 > grade
评分标准|量规 > rubric
学生 > student
老师|教师 > teacher
班级|课堂|课程|教案 > class lesson
公司|团队|同事 > company team
翻译|语言 > translate language
销售|销量|报告|收入 > sales report revenue
连接|账户|账号 > connect account
发票|会计|记账 > invoice accounting
文件夹|上传 > folder upload
代码|编程|脚本 > code
谁创造了你|什么模型|你是谁 > who made model vixi

# ---------------------------------------------------------------- Japanese
リマインド|思い出させ|通知して|忘れないように > remind reminder
毎日|毎週|毎月 > every recurring schedule
予定|スケジュール > schedule
支払|払って|購入|買って|買う > pay payment buy
返金|返品 > refund return
割引|セール|クーポン > discount sale
注文 > order
商品|製品|価格|値段 > product price
在庫 > inventory stock
顧客|お客様 > customer
送って|送信|発送|配送 > send ship shipping
追跡 > tracking
フライト|航空券|飛行機 > flight
予約 > book
メール > email mail
カレンダー|会議|ミーティング|イベント > calendar meeting event
ファイル|書類|文書|ドキュメント > file document
スプレッドシート|エクセル|表計算 > spreadsheet excel
グラフ|チャート > chart
プレゼン|スライド > presentation slides
画像|写真 > image photo
変換 > convert
添付 > attachment
共有 > share
ダウンロード > download
メッセージ|チャット > message chat
パソコン|コンピュータ|ノートパソコン|マック > computer mac laptop
アプリ|ソフト > app
開いて|開く|クリック > open click
画面|ウィンドウ > screen window
ブラウザ|サイト|ウェブページ > browser website
ログイン|パスワード > login sign password
検索|調べて|リサーチ > search research
音楽|曲|再生 > music song play
メモ|ノート > notes
タスク|やること|宿題 > task todo homework
エラー|動かない|直して|修正|壊れ > error fix broken failed
覚えて|記憶|忘れて > remember memory forget
スキル > skill
説明|教えて > explain
試験|テスト > exam test
クイズ|小テスト > quiz
単語カード|フラッシュカード > flashcards
勉強|復習 > study
ヒント > hint
採点|成績 > grade
ルーブリック|評価基準 > rubric
生徒|学生 > student
先生|教師 > teacher
クラス|授業 > class lesson
会社|チーム|同僚 > company team
翻訳|言語 > translate language
売上|レポート|報告 > sales report revenue
接続|アカウント|連携 > connect account
請求書|会計 > invoice accounting
フォルダ|アップロード > folder upload
コード|プログラム > code
誰が作った|どのモデル|あなたは誰 > who made model vixi

# ---------------------------------------------------------------- Hindi
याद दिला|याद दिलाना|रिमाइंडर|याद दिलाओ > remind reminder
हर दिन|रोज़|रोज|हर हफ्ते|हर सोमवार > every recurring schedule
शेड्यूल|समय तय > schedule
भुगतान|पेमेंट|पैसे दो|खरीद|खरीदो|खरीदना > pay payment buy
रिफंड|पैसे वापस|वापसी > refund return
छूट|डिस्काउंट|सेल|ऑफर > discount sale
ऑर्डर > order
उत्पाद|प्रोडक्ट|कीमत|दाम > product price
स्टॉक|इन्वेंटरी > inventory stock
ग्राहक > customer
भेजो|भेजें|भेजना|शिपिंग > send ship shipping
ट्रैकिंग > tracking
फ्लाइट|उड़ान|हवाई टिकट > flight
बुक|बुकिंग > book
ईमेल|मेल > email mail
कैलेंडर|मीटिंग|बैठक|इवेंट > calendar meeting event
फ़ाइल|फाइल|दस्तावेज़|दस्तावेज > file document
स्प्रेडशीट|एक्सेल > spreadsheet excel
चार्ट|ग्राफ > chart
प्रेजेंटेशन|स्लाइड > presentation slides
तस्वीर|फोटो|फ़ोटो|इमेज > image photo
बदलो|कन्वर्ट > convert
अटैचमेंट|संलग्न > attachment
शेयर > share
डाउनलोड > download
संदेश|मैसेज|चैट > message chat
कंप्यूटर|लैपटॉप|मैक > computer mac laptop
ऐप|एप्लिकेशन|प्रोग्राम > app
खोलो|खोलें|क्लिक > open click
स्क्रीन|विंडो > screen window
ब्राउज़र|ब्राउजर|वेबसाइट|साइट > browser website
लॉगिन|पासवर्ड > login sign password
खोजो|खोजें|सर्च|ढूंढो|रिसर्च > search research
संगीत|गाना|गाने|बजाओ > music song play
नोट्स|नोट > notes
काम|टास्क|होमवर्क > task todo homework
गलती|त्रुटि|एरर|काम नहीं कर|ठीक करो > error fix broken failed
याद रखो|याद रखना|भूल जाओ|मेमोरी > remember memory forget
स्किल|कौशल > skill
समझाओ|समझाइए|समझा > explain
परीक्षा|एग्जाम|टेस्ट > exam test
क्विज़|क्विज > quiz
फ्लैशकार्ड > flashcards
पढ़ाई|पढ़ना|पढ़ाई करनी|रिवीजन > study
संकेत|हिंट > hint
ग्रेड|नंबर दो|जांचो > grade
रूब्रिक > rubric
छात्र|विद्यार्थी|स्टूडेंट > student
शिक्षक|टीचर > teacher
कक्षा|क्लास|पाठ > class lesson
कंपनी|टीम|सहकर्मी > company team
अनुवाद|भाषा > translate language
बिक्री|रिपोर्ट|सेल्स > sales report revenue
कनेक्ट|खाता|अकाउंट > connect account
इनवॉइस|बिल|अकाउंटिंग > invoice accounting
फ़ोल्डर|फोल्डर|अपलोड > folder upload
कोड|प्रोग्रामिंग|स्क्रिप्ट > code
तुम्हें किसने बनाया|कौन सा मॉडल|तुम कौन हो > who made model vixi
व्हाट्सएप|व्हाट्सऐप > whatsapp

# ---------------------------------------------------------------- English shorthand and everyday synonyms
tmrw|tmr|tomoz|2moro|tomorow|tommorow > tomorrow
msg|msgs|txt > message
pic|pics|selfie > photo image
ppt|pptx|powerpoint|keynote|deck|slideshow > presentation slides
xls|xlsx|sheet|sheets > spreadsheet excel
doc|docx|word doc > document
appt|appointment > meeting calendar
pls|plz|thx|ty > please
shop|webshop|e-shop|storefront > store shopify
merch|item|items|goods|listing > product
coupon|promo|voucher > discount
spenders|buyers|shoppers|clients > customers
left in stock|units left|remaining > stock inventory
raise|increase|bump|hike > raise increase
cost|costs|pricing|subscription|plan|billing > price plan billing
laptop|macbook|imac|pc|desktop > computer
cpu|disk|folder|folders > computer files
gmail|inbox > email gmail google
outlook|hotmail > email outlook microsoft
ticket|tickets > issue ticket
song|songs|tune|tunes|playlist > music spotify
reminder|alarm|nudge > remind
checklist|to-do|todo list|step by step > plan planning
summarise|summarize|summary|tldr|tl;dr > summarize read
screenshot|screenshots|screen shot|captura|capture d'écran|bildschirmfoto|captura de tela|schermata|اسکرین شات|لقطة شاشة|ekran görüntüsü|скриншот|截图|截屏|スクショ|スクリーンショット|स्क्रीनशॉट > screenshot image photo
custa|cuesta|coûte|combien coûte|kostet|was kostet|costa|quanto costa|quanto custa|هزینه|چقدر هزینه|تكلفة|كم سعر|fiyatı ne|ne kadar|сколько стоит|стоимость|多少钱|价格多少|いくら|料金|कितना खर्च|कीमत क्या > cost price plan billing
no me digas la respuesta|sin darme la respuesta|ne me donne pas la réponse|sans me donner la réponse|sag mir nicht die lösung|ohne die lösung|não me diga a resposta|sem me dar a resposta|non dirmi la risposta|جواب را نگو|جواب رو نگو|لا تعطني الجواب|cevabı söyleme|не говори ответ|не давай ответ|别告诉我答案|别直接告诉我|不要告诉我答案|一步步引导|引导我|答えを言わないで|答えは教えないで|जवाब मत बताओ|उत्तर मत बताओ > hint socratic guide answer
respuesta|réponse|lösung|antwort|resposta|risposta|جواب|پاسخ|الجواب|cevap|ответ|答案|答え|जवाब|उत्तर > answer
самолет|самолёт|авиа > flight
# ---------------------------------------------------------------- more everyday concepts in other languages
tienda|tiendas|mi tienda|boutique|magasin|ma boutique|laden|onlineshop|online-shop|loja|minha loja|negozio|فروشگاه|مغازه|متجر|المتجر|mağaza|mağazam|magaza|магазин|магазине|店铺|商店|网店|ショップ|ストア|दुकान|स्टोर > store shopify
quedan|queda|restent|reste|übrig|restam|sobrou|sobram|rimasti|rimaste|باقی مانده|مانده|متبقي|المتبقي|kaldı|kalan|осталось|остались|剩|还剩|剩下|残り|बची|बचे|बचा > stock inventory left
aumenta|aumentar|subir|sube|augmente|augmenter|hoch|erhöhe|erhöhen|aumente|alza|افزایش|بالا ببر|زيادة|زد|ارفع|artır|artir|yükselt|повысь|повысить|подними|提高|涨价|上调|値上げ|上げて|बढ़ाओ|बढ़ा दो > raise increase price
todos|todas|tous|toutes|alle|tutti|tutte|همه|همه‌ی|كل|جميع|tüm|tümü|hepsi|все|всех|всё|所有|全部|すべて|全て|सभी|सब > all every bulk
resumen|resume|resumir|résume|résumer|résumé|zusammenfassen|zusammenfassung|fasse|riassumi|riassunto|خلاصه|خلاصه کن|لخص|تلخيص|özetle|özet|кратко|резюме|суммируй|перескажи|总结|摘要|概括|要約|まとめて|まとめ|सारांश|संक्षेप > summarize read
publica|publicar|publie|publier|poste|posten|veröffentliche|veröffentlichen|postar|pubblica|pubblicare|پست کن|منتشر کن|انشر|نشر|paylaş|yayınla|опубликуй|запости|发布|发帖|投稿|पोस्ट > post
página|pagina|seite|صفحه‌ای|صفحة|sayfa|sayfası|страница|страницу|页面|ページ|पेज|पृष्ठ > page
no enviado|no enviados|sin enviar|non expédié|non expédiées|nicht versendet|não enviado|não enviados|non spedito|non spediti|ارسال نشده|لم يشحن|لم تشحن|gönderilmemiş|gönderilmedi|не отправлен|не отправлено|не отправлены|未发货|未発送|नहीं भेजे > unfulfilled fulfillment ship
pdf|پی دی اف|پی‌دی‌اف|بي دي اف|пдф|पीडीएफ > pdf
camiseta|camisetas|t-shirt|tshirt|maglietta|تی شرت|تيشيرت|tişört|футболк|t恤|tシャツ|टी-शर्ट > product shirt
nuevo|nueva|nouveau|nouvelle|neu|neue|neuen|novo|nova|nuovo|nuova|جدید|جديد|yeni|новый|новую|新|新しい|नया|नई > new
"""


def entries() -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for line in _TABLE.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or ">" not in line:
            continue
        left, _, right = line.rpartition(">")
        for form in left.split("|"):
            if form.strip():
                out.append((form.strip(), right.strip()))
    return out
