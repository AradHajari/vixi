// Vixi Payments — the ledger page: spending limits, this month's spend against them, and every
// purchase the agent asked for (desktop half of vixi/plugins/bundled/vixi_payments).
//
// Built into the renderer like upstream's radio/kanban, off until turned on in Capabilities ›
// Plugins. Data comes from the agent plugin's dashboard routes (`/api/plugins/vixi-payments/...`,
// vixi_payments/dashboard/plugin_api.py); while the agent half is off or absent on the connected
// gateway those routes 404 and the page says how to turn it on. Only the SDK's own components.
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input,
  Loader, PanelEmpty, PanelHeader, PanelPill, PanelSectionLabel, ROUTES_AREA, Select, SelectContent,
  SelectItem, SelectTrigger, SelectValue, SIDEBAR_NAV_AREA, host, queryClient, usePluginI18n, useQuery
} from '@hermes/plugin-sdk'
import { useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'vixi-payments'
const PATH = '/payments'
const STATUSES = ['pending', 'approved', 'completed', 'refused', 'declined', 'canceled', 'expired', 'failed']
const TONE = { pending: 'warn', approved: 'good', completed: 'good', refused: 'bad', declined: 'bad', failed: 'bad' }

const EN = {
  payments: 'Payments', subtitle: 'Your spending limits and every purchase Vixi asked you to approve.',
  testMode: 'Test mode', liveMode: 'Live',
  testNote: 'Test mode: only Stripe test cards and Duffel test bookings can be used. Live payments are turned on in Settings › Plugins › Vixi Payments.',
  editLimits: 'Edit limits', thisMonth: 'This month', spent: 'Spent', of: (spent, limit) => `${spent} of ${limit}`,
  left: left => `${left} left`, noLimit: 'No limit', perPurchase: 'Per purchase', perPurchaseNote: 'Largest single purchase', monthly: 'Monthly',
  merchants: 'Merchant limits', categories: 'Category limits', blocked: 'Blocked',
  purchases: 'Purchases', noPurchases: 'No purchases yet',
  noPurchasesBody: 'When Vixi wants to buy something, it asks you first. Every request shows up here.',
  unavailable: 'Payments are off here',
  unavailableBody: 'Turn on Vixi Payments in Capabilities › Plugins for this agent, then come back.',
  loadFailed: 'Could not load payments', retry: 'Try again', charged: c => `charged ${c}`,
  ref: r => `ref ${r}`, until: t => `approved until ${t}`, receipt: 'Receipt',
  editTitle: 'Spending limits', editBody: 'Vixi refuses a purchase that would go over any of these. Leave a field empty for no limit; 0 blocks.',
  merchant: 'Merchant (e.g. amazon.com)', amount: 'Amount', category: 'Category', addMerchant: 'Add merchant',
  addCategory: 'Add category', remove: 'Remove', cancel: 'Cancel', save: 'Save limits', saved: 'Limits saved',
  saveFailed: 'Limits not saved',
  status: {
    pending: 'Waiting', approved: 'Approved', completed: 'Paid', refused: 'Over limit', declined: 'Declined',
    canceled: 'Canceled', expired: 'Expired', failed: 'Failed'
  },
  cat: {
    groceries: 'Groceries', food_delivery: 'Food delivery', restaurants: 'Restaurants', travel: 'Travel',
    transport: 'Transport', shopping: 'Shopping', electronics: 'Electronics', subscriptions: 'Subscriptions',
    software: 'Software', entertainment: 'Entertainment', utilities: 'Utilities', health: 'Health',
    education: 'Education', gifts: 'Gifts', other: 'Other'
  }
}

export const LOCALES = {
  en: EN,
  de: {
    ...EN, payments: 'Zahlungen', subtitle: 'Deine Ausgabenlimits und jeder Kauf, den Vixi dir zur Freigabe vorgelegt hat.',
    testMode: 'Testmodus', liveMode: 'Live',
    testNote: 'Testmodus: Nur Stripe-Testkarten und Duffel-Testbuchungen funktionieren. Echte Zahlungen schaltest du unter Einstellungen › Plugins › Vixi Payments ein.',
    editLimits: 'Limits bearbeiten', thisMonth: 'Dieser Monat', spent: 'Ausgegeben', of: (s, l) => `${s} von ${l}`,
    left: l => `${l} übrig`, noLimit: 'Kein Limit', perPurchase: 'Pro Kauf', perPurchaseNote: 'Größter einzelner Kauf', monthly: 'Monatlich',
    merchants: 'Händlerlimits', categories: 'Kategorielimits', blocked: 'Gesperrt', purchases: 'Käufe',
    noPurchases: 'Noch keine Käufe', noPurchasesBody: 'Bevor Vixi etwas kauft, fragt es dich. Jede Anfrage erscheint hier.',
    unavailable: 'Zahlungen sind hier aus', unavailableBody: 'Schalte Vixi Payments unter Funktionen › Plugins für diesen Agenten ein und komm dann zurück.',
    loadFailed: 'Zahlungen konnten nicht geladen werden', retry: 'Erneut versuchen', charged: c => `belastet ${c}`,
    ref: r => `Ref. ${r}`, until: t => `freigegeben bis ${t}`, receipt: 'Beleg', editTitle: 'Ausgabenlimits',
    editBody: 'Vixi lehnt jeden Kauf ab, der eines dieser Limits überschreitet. Leer heißt kein Limit; 0 sperrt.',
    merchant: 'Händler (z. B. amazon.com)', amount: 'Betrag', category: 'Kategorie', addMerchant: 'Händler hinzufügen',
    addCategory: 'Kategorie hinzufügen', remove: 'Entfernen', cancel: 'Abbrechen', save: 'Limits speichern',
    saved: 'Limits gespeichert', saveFailed: 'Limits nicht gespeichert',
    status: { pending: 'Wartet', approved: 'Freigegeben', completed: 'Bezahlt', refused: 'Über dem Limit', declined: 'Abgelehnt', canceled: 'Storniert', expired: 'Abgelaufen', failed: 'Fehlgeschlagen' },
    cat: { groceries: 'Lebensmittel', food_delivery: 'Essenslieferung', restaurants: 'Restaurants', travel: 'Reisen', transport: 'Verkehr', shopping: 'Einkaufen', electronics: 'Elektronik', subscriptions: 'Abos', software: 'Software', entertainment: 'Unterhaltung', utilities: 'Nebenkosten', health: 'Gesundheit', education: 'Bildung', gifts: 'Geschenke', other: 'Sonstiges' }
  },
  es: {
    ...EN, payments: 'Pagos', subtitle: 'Tus límites de gasto y cada compra que Vixi te pidió aprobar.',
    testMode: 'Modo de prueba', liveMode: 'Real',
    testNote: 'Modo de prueba: solo se pueden usar tarjetas de prueba de Stripe y reservas de prueba de Duffel. Los pagos reales se activan en Ajustes › Plugins › Vixi Payments.',
    editLimits: 'Editar límites', thisMonth: 'Este mes', spent: 'Gastado', of: (s, l) => `${s} de ${l}`,
    left: l => `quedan ${l}`, noLimit: 'Sin límite', perPurchase: 'Por compra', perPurchaseNote: 'Compra individual máxima', monthly: 'Mensual',
    merchants: 'Límites por comercio', categories: 'Límites por categoría', blocked: 'Bloqueado', purchases: 'Compras',
    noPurchases: 'Aún no hay compras', noPurchasesBody: 'Cuando Vixi quiera comprar algo, te lo preguntará primero. Cada solicitud aparece aquí.',
    unavailable: 'Los pagos están desactivados aquí', unavailableBody: 'Activa Vixi Payments en Capacidades › Plugins para este agente y vuelve.',
    loadFailed: 'No se pudieron cargar los pagos', retry: 'Reintentar', charged: c => `cobrado ${c}`,
    ref: r => `ref. ${r}`, until: t => `aprobada hasta ${t}`, receipt: 'Recibo', editTitle: 'Límites de gasto',
    editBody: 'Vixi rechaza cualquier compra que supere uno de estos límites. Deja un campo vacío para no poner límite; 0 bloquea.',
    merchant: 'Comercio (p. ej. amazon.com)', amount: 'Importe', category: 'Categoría', addMerchant: 'Añadir comercio',
    addCategory: 'Añadir categoría', remove: 'Quitar', cancel: 'Cancelar', save: 'Guardar límites',
    saved: 'Límites guardados', saveFailed: 'No se guardaron los límites',
    status: { pending: 'En espera', approved: 'Aprobada', completed: 'Pagada', refused: 'Supera el límite', declined: 'Rechazada', canceled: 'Cancelada', expired: 'Caducada', failed: 'Fallida' },
    cat: { groceries: 'Supermercado', food_delivery: 'Comida a domicilio', restaurants: 'Restaurantes', travel: 'Viajes', transport: 'Transporte', shopping: 'Compras', electronics: 'Electrónica', subscriptions: 'Suscripciones', software: 'Software', entertainment: 'Ocio', utilities: 'Suministros', health: 'Salud', education: 'Educación', gifts: 'Regalos', other: 'Otros' }
  },
  fr: {
    ...EN, payments: 'Paiements', subtitle: 'Vos plafonds de dépenses et chaque achat que Vixi vous a demandé d’approuver.',
    testMode: 'Mode test', liveMode: 'Réel',
    testNote: 'Mode test : seules les cartes de test Stripe et les réservations de test Duffel fonctionnent. Les paiements réels s’activent dans Réglages › Plugins › Vixi Payments.',
    editLimits: 'Modifier les plafonds', thisMonth: 'Ce mois-ci', spent: 'Dépensé', of: (s, l) => `${s} sur ${l}`,
    left: l => `reste ${l}`, noLimit: 'Sans plafond', perPurchase: 'Par achat', perPurchaseNote: 'Achat unique le plus élevé', monthly: 'Mensuel',
    merchants: 'Plafonds par marchand', categories: 'Plafonds par catégorie', blocked: 'Bloqué', purchases: 'Achats',
    noPurchases: 'Aucun achat pour l’instant', noPurchasesBody: 'Avant d’acheter quoi que ce soit, Vixi vous demande. Chaque demande apparaît ici.',
    unavailable: 'Les paiements sont désactivés ici', unavailableBody: 'Activez Vixi Payments dans Capacités › Plugins pour cet agent, puis revenez.',
    loadFailed: 'Impossible de charger les paiements', retry: 'Réessayer', charged: c => `débité ${c}`,
    ref: r => `réf. ${r}`, until: t => `approuvé jusqu’à ${t}`, receipt: 'Reçu', editTitle: 'Plafonds de dépenses',
    editBody: 'Vixi refuse tout achat qui dépasserait l’un de ces plafonds. Laissez vide pour aucun plafond ; 0 bloque.',
    merchant: 'Marchand (ex. amazon.com)', amount: 'Montant', category: 'Catégorie', addMerchant: 'Ajouter un marchand',
    addCategory: 'Ajouter une catégorie', remove: 'Retirer', cancel: 'Annuler', save: 'Enregistrer',
    saved: 'Plafonds enregistrés', saveFailed: 'Plafonds non enregistrés',
    status: { pending: 'En attente', approved: 'Approuvé', completed: 'Payé', refused: 'Au-delà du plafond', declined: 'Refusé', canceled: 'Annulé', expired: 'Expiré', failed: 'Échec' },
    cat: { groceries: 'Courses', food_delivery: 'Livraison de repas', restaurants: 'Restaurants', travel: 'Voyages', transport: 'Transports', shopping: 'Shopping', electronics: 'Électronique', subscriptions: 'Abonnements', software: 'Logiciels', entertainment: 'Loisirs', utilities: 'Factures', health: 'Santé', education: 'Éducation', gifts: 'Cadeaux', other: 'Autre' }
  },
  ru: {
    ...EN, payments: 'Платежи', subtitle: 'Ваши лимиты расходов и каждая покупка, которую Vixi просил одобрить.',
    testMode: 'Тестовый режим', liveMode: 'Реальные',
    testNote: 'Тестовый режим: работают только тестовые карты Stripe и тестовые брони Duffel. Реальные платежи включаются в Настройки › Плагины › Vixi Payments.',
    editLimits: 'Изменить лимиты', thisMonth: 'Этот месяц', spent: 'Потрачено', of: (s, l) => `${s} из ${l}`,
    left: l => `осталось ${l}`, noLimit: 'Без лимита', perPurchase: 'На покупку', perPurchaseNote: 'Самая крупная разовая покупка', monthly: 'В месяц',
    merchants: 'Лимиты по продавцам', categories: 'Лимиты по категориям', blocked: 'Запрещено', purchases: 'Покупки',
    noPurchases: 'Покупок пока нет', noPurchasesBody: 'Прежде чем что-то купить, Vixi спрашивает вас. Каждый запрос появится здесь.',
    unavailable: 'Платежи здесь выключены', unavailableBody: 'Включите Vixi Payments в разделе Возможности › Плагины для этого агента и вернитесь.',
    loadFailed: 'Не удалось загрузить платежи', retry: 'Повторить', charged: c => `списано ${c}`,
    ref: r => `№ ${r}`, until: t => `одобрено до ${t}`, receipt: 'Чек', editTitle: 'Лимиты расходов',
    editBody: 'Vixi отклонит покупку, которая превысит любой из этих лимитов. Пустое поле — без лимита; 0 — запрет.',
    merchant: 'Продавец (например, amazon.com)', amount: 'Сумма', category: 'Категория', addMerchant: 'Добавить продавца',
    addCategory: 'Добавить категорию', remove: 'Удалить', cancel: 'Отмена', save: 'Сохранить лимиты',
    saved: 'Лимиты сохранены', saveFailed: 'Лимиты не сохранены',
    status: { pending: 'Ожидает', approved: 'Одобрено', completed: 'Оплачено', refused: 'Сверх лимита', declined: 'Отклонено', canceled: 'Отменено', expired: 'Истекло', failed: 'Ошибка' },
    cat: { groceries: 'Продукты', food_delivery: 'Доставка еды', restaurants: 'Рестораны', travel: 'Путешествия', transport: 'Транспорт', shopping: 'Покупки', electronics: 'Электроника', subscriptions: 'Подписки', software: 'Программы', entertainment: 'Развлечения', utilities: 'Коммунальные', health: 'Здоровье', education: 'Образование', gifts: 'Подарки', other: 'Другое' }
  },
  ar: {
    ...EN, payments: 'المدفوعات', subtitle: 'حدود إنفاقك وكل عملية شراء طلب Vixi موافقتك عليها.',
    testMode: 'وضع الاختبار', liveMode: 'حقيقي',
    testNote: 'وضع الاختبار: لا يمكن استخدام سوى بطاقات Stripe التجريبية وحجوزات Duffel التجريبية. تُفعَّل المدفوعات الحقيقية من الإعدادات › الإضافات › Vixi Payments.',
    editLimits: 'تعديل الحدود', thisMonth: 'هذا الشهر', spent: 'المُنفَق', of: (s, l) => `${s} من ${l}`,
    left: l => `المتبقي ${l}`, noLimit: 'بلا حد', perPurchase: 'لكل عملية شراء', perPurchaseNote: 'أكبر عملية شراء واحدة', monthly: 'شهريًا',
    merchants: 'حدود التجار', categories: 'حدود الفئات', blocked: 'محظور', purchases: 'المشتريات',
    noPurchases: 'لا توجد مشتريات بعد', noPurchasesBody: 'عندما يريد Vixi شراء شيء ما يسألك أولًا. يظهر كل طلب هنا.',
    unavailable: 'المدفوعات متوقفة هنا', unavailableBody: 'فعّل Vixi Payments من القدرات › الإضافات لهذا الوكيل ثم عد إلى هنا.',
    loadFailed: 'تعذّر تحميل المدفوعات', retry: 'إعادة المحاولة', charged: c => `خُصم ${c}`,
    ref: r => `مرجع ${r}`, until: t => `موافق عليه حتى ${t}`, receipt: 'الإيصال', editTitle: 'حدود الإنفاق',
    editBody: 'يرفض Vixi أي عملية شراء تتجاوز أحد هذه الحدود. اترك الحقل فارغًا لعدم وضع حد؛ و0 يحظر.',
    merchant: 'التاجر (مثل amazon.com)', amount: 'المبلغ', category: 'الفئة', addMerchant: 'إضافة تاجر',
    addCategory: 'إضافة فئة', remove: 'إزالة', cancel: 'إلغاء', save: 'حفظ الحدود',
    saved: 'تم حفظ الحدود', saveFailed: 'لم تُحفظ الحدود',
    status: { pending: 'بانتظار الرد', approved: 'موافق عليه', completed: 'مدفوع', refused: 'يتجاوز الحد', declined: 'مرفوض', canceled: 'ملغى', expired: 'منتهي', failed: 'فشل' },
    cat: { groceries: 'البقالة', food_delivery: 'توصيل الطعام', restaurants: 'المطاعم', travel: 'السفر', transport: 'المواصلات', shopping: 'التسوق', electronics: 'الإلكترونيات', subscriptions: 'الاشتراكات', software: 'البرمجيات', entertainment: 'الترفيه', utilities: 'الفواتير', health: 'الصحة', education: 'التعليم', gifts: 'الهدايا', other: 'أخرى' }
  },
  ja: {
    ...EN, payments: '支払い', subtitle: '支出の上限と、Vixi が承認を求めたすべての購入。',
    testMode: 'テストモード', liveMode: '本番',
    testNote: 'テストモード：Stripe のテストカードと Duffel のテスト予約だけが使えます。本番の支払いは 設定 › プラグイン › Vixi Payments でオンにします。',
    editLimits: '上限を編集', thisMonth: '今月', spent: '使用額', of: (s, l) => `${s} / ${l}`,
    left: l => `残り ${l}`, noLimit: '上限なし', perPurchase: '1 回あたり', perPurchaseNote: '1 回の購入の上限', monthly: '月間',
    merchants: 'ストア別の上限', categories: 'カテゴリ別の上限', blocked: 'ブロック', purchases: '購入',
    noPurchases: 'まだ購入はありません', noPurchasesBody: 'Vixi は何かを買う前に必ずあなたに確認します。その依頼はすべてここに表示されます。',
    unavailable: 'ここでは支払いがオフです', unavailableBody: 'このエージェントの 機能 › プラグイン で Vixi Payments をオンにしてから戻ってください。',
    loadFailed: '支払いを読み込めませんでした', retry: '再試行', charged: c => `請求額 ${c}`,
    ref: r => `参照 ${r}`, until: t => `${t} まで承認済み`, receipt: '領収書', editTitle: '支出の上限',
    editBody: 'いずれかの上限を超える購入は Vixi が断ります。空欄は上限なし、0 はブロックです。',
    merchant: 'ストア（例：amazon.com）', amount: '金額', category: 'カテゴリ', addMerchant: 'ストアを追加',
    addCategory: 'カテゴリを追加', remove: '削除', cancel: 'キャンセル', save: '上限を保存',
    saved: '上限を保存しました', saveFailed: '上限を保存できませんでした',
    status: { pending: '確認待ち', approved: '承認済み', completed: '支払い済み', refused: '上限超過', declined: '拒否', canceled: 'キャンセル', expired: '期限切れ', failed: '失敗' },
    cat: { groceries: '食料品', food_delivery: 'フードデリバリー', restaurants: '外食', travel: '旅行', transport: '交通', shopping: 'ショッピング', electronics: '家電', subscriptions: 'サブスクリプション', software: 'ソフトウェア', entertainment: 'エンタメ', utilities: '公共料金', health: '健康', education: '教育', gifts: 'ギフト', other: 'その他' }
  },
  zh: {
    ...EN, payments: '付款', subtitle: '你的消费上限，以及 Vixi 请你批准的每一笔购买。',
    testMode: '测试模式', liveMode: '真实',
    testNote: '测试模式：只能使用 Stripe 测试卡和 Duffel 测试预订。真实付款在 设置 › 插件 › Vixi Payments 中开启。',
    editLimits: '编辑上限', thisMonth: '本月', spent: '已花费', of: (s, l) => `${s} / ${l}`,
    left: l => `剩余 ${l}`, noLimit: '不限', perPurchase: '每笔', perPurchaseNote: '单笔购买上限', monthly: '每月',
    merchants: '商家上限', categories: '类别上限', blocked: '已禁止', purchases: '购买记录',
    noPurchases: '还没有购买', noPurchasesBody: 'Vixi 买任何东西之前都会先问你。每个请求都会显示在这里。',
    unavailable: '此处未开启付款', unavailableBody: '在此智能体的 能力 › 插件 中开启 Vixi Payments，然后再回来。',
    loadFailed: '无法加载付款', retry: '重试', charged: c => `实付 ${c}`,
    ref: r => `编号 ${r}`, until: t => `批准有效至 ${t}`, receipt: '收据', editTitle: '消费上限',
    editBody: '超过任一上限的购买都会被 Vixi 拒绝。留空表示不限；0 表示禁止。',
    merchant: '商家（例如 amazon.com）', amount: '金额', category: '类别', addMerchant: '添加商家',
    addCategory: '添加类别', remove: '移除', cancel: '取消', save: '保存上限',
    saved: '上限已保存', saveFailed: '上限未保存',
    status: { pending: '等待中', approved: '已批准', completed: '已付款', refused: '超出上限', declined: '已拒绝', canceled: '已取消', expired: '已过期', failed: '失败' },
    cat: { groceries: '日用杂货', food_delivery: '外卖', restaurants: '餐厅', travel: '旅行', transport: '交通', shopping: '购物', electronics: '电子产品', subscriptions: '订阅', software: '软件', entertainment: '娱乐', utilities: '水电煤', health: '健康', education: '教育', gifts: '礼物', other: '其他' }
  },
  'zh-hant': {
    ...EN, payments: '付款', subtitle: '你的消費上限，以及 Vixi 請你核准的每一筆購買。',
    testMode: '測試模式', liveMode: '真實',
    testNote: '測試模式：只能使用 Stripe 測試卡和 Duffel 測試訂位。真實付款在 設定 › 外掛程式 › Vixi Payments 中開啟。',
    editLimits: '編輯上限', thisMonth: '本月', spent: '已花費', of: (s, l) => `${s} / ${l}`,
    left: l => `剩餘 ${l}`, noLimit: '不限', perPurchase: '每筆', perPurchaseNote: '單筆購買上限', monthly: '每月',
    merchants: '商家上限', categories: '類別上限', blocked: '已禁止', purchases: '購買紀錄',
    noPurchases: '還沒有購買', noPurchasesBody: 'Vixi 購買任何東西之前都會先問你。每個請求都會顯示在這裡。',
    unavailable: '此處未開啟付款', unavailableBody: '在此代理的 功能 › 外掛程式 中開啟 Vixi Payments，然後再回來。',
    loadFailed: '無法載入付款', retry: '重試', charged: c => `實付 ${c}`,
    ref: r => `編號 ${r}`, until: t => `核准有效至 ${t}`, receipt: '收據', editTitle: '消費上限',
    editBody: '超過任一上限的購買都會被 Vixi 拒絕。留空表示不限；0 表示禁止。',
    merchant: '商家（例如 amazon.com）', amount: '金額', category: '類別', addMerchant: '新增商家',
    addCategory: '新增類別', remove: '移除', cancel: '取消', save: '儲存上限',
    saved: '上限已儲存', saveFailed: '上限未儲存',
    status: { pending: '等待中', approved: '已核准', completed: '已付款', refused: '超出上限', declined: '已拒絕', canceled: '已取消', expired: '已過期', failed: '失敗' },
    cat: { groceries: '日用雜貨', food_delivery: '外送', restaurants: '餐廳', travel: '旅行', transport: '交通', shopping: '購物', electronics: '電子產品', subscriptions: '訂閱', software: '軟體', entertainment: '娛樂', utilities: '水電瓦斯', health: '健康', education: '教育', gifts: '禮物', other: '其他' }
  }
}

// Built-in plugins are not scanned by Tailwind: only this page's layout lives here.
const CSS = `
.vixi-pay-page{display:flex;flex-direction:column;height:100%;min-height:0;padding:16px 20px 0}
.vixi-pay-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-bottom:24px}
.vixi-pay-note{color:var(--ui-text-tertiary);font-size:12px;margin:2px 0 12px;max-width:44rem}
.vixi-pay-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:10px;margin:6px 0 16px}
.vixi-pay-card{border:1px solid var(--ui-border,rgba(127,127,127,.2));border-radius:10px;padding:10px 12px;min-width:0}
.vixi-pay-card-top{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--ui-text-secondary)}
.vixi-pay-big{font-size:18px;font-weight:600;font-variant-numeric:tabular-nums;margin:4px 0 6px;color:var(--ui-text-primary)}
.vixi-pay-bar{height:6px;border-radius:999px;background:var(--ui-border,rgba(127,127,127,.18));overflow:hidden}
.vixi-pay-bar>span{display:block;height:100%;border-radius:999px;background:var(--ui-accent)}
.vixi-pay-bar[data-high=true]>span{background:#d97706}
.vixi-pay-sub{font-size:11px;color:var(--ui-text-tertiary);margin-top:5px;font-variant-numeric:tabular-nums}
.vixi-pay-row{display:grid;grid-template-columns:6.5rem minmax(0,1fr) auto auto;gap:10px;align-items:center;padding:8px 2px;border-bottom:1px solid var(--ui-border,rgba(127,127,127,.12));font-size:13px}
.vixi-pay-date{color:var(--ui-text-tertiary);font-size:12px;font-variant-numeric:tabular-nums}
.vixi-pay-what{min-width:0}
.vixi-pay-what>div{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.vixi-pay-what>div+div{color:var(--ui-text-tertiary);font-size:12px}
.vixi-pay-amount{font-variant-numeric:tabular-nums;text-align:end;white-space:nowrap}
.vixi-pay-form{display:grid;grid-template-columns:1fr 7rem auto;gap:8px;align-items:center;margin-top:6px}
.vixi-pay-form label{color:var(--ui-text-secondary);font-size:12px}
.vixi-pay-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.vixi-pay-error{color:var(--destructive,#dc2626);font-size:12px;margin-top:8px}
`

let rest = null
let style = null
const KEY = [ID, 'overview']
const refresh = () => queryClient.invalidateQueries({ queryKey: KEY })

/** `rest` rejects with "<status>: <body>"; the status and FastAPI's `detail`, when present. */
function failure(err) {
  const text = (err && err.message) || String(err)
  const match = /^(\d{3}):\s*([\s\S]*)$/.exec(text)
  if (!match) return { status: 0, detail: text }
  let detail = match[2]
  try {
    const body = JSON.parse(detail)
    if (body && typeof body.detail === 'string') detail = body.detail
  } catch {}
  return { status: Number(match[1]), detail }
}

const shortDate = iso => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '')
const shortTime = iso => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '')

function Meter({ t, label, bar, note }) {
  const fraction = bar.fraction ?? 0
  return jsxs('div', {
    className: 'vixi-pay-card',
    children: [
      jsxs('div', { className: 'vixi-pay-card-top', children: [
        jsx('span', { children: label }),
        bar.blocked ? jsx(PanelPill, { tone: 'bad', children: t('blocked') }) : null
      ] }),
      jsx('div', { className: 'vixi-pay-big', children: bar.limit && !bar.blocked ? t('of', bar.spent, bar.limit) : bar.spent }),
      bar.limit && !bar.blocked
        ? jsx('div', { className: 'vixi-pay-bar', 'data-high': fraction >= 0.8, children: jsx('span', { style: { width: `${Math.round(fraction * 100)}%` } }) })
        : null,
      jsx('div', { className: 'vixi-pay-sub', children: note || (bar.blocked ? '' : bar.limit ? t('left', bar.left) : t('noLimit')) })
    ]
  })
}

function PurchaseRow({ t, p }) {
  const extra = [p.charged && p.charged !== p.amount ? t('charged', p.charged) : '', p.reference ? t('ref', p.reference) : '',
    p.approved_until ? t('until', shortTime(p.approved_until)) : '', p.reason || ''].filter(Boolean).join(' · ')
  return jsxs('div', {
    className: 'vixi-pay-row',
    children: [
      jsx('span', { className: 'vixi-pay-date', children: shortDate(p.created_at) }),
      jsxs('div', { className: 'vixi-pay-what', children: [
        jsx('div', { children: `${p.merchant}${p.purpose ? ` — ${p.purpose}` : ''}` }),
        jsx('div', { children: [t(`cat.${p.category}`), extra].filter(Boolean).join(' · ') })
      ] }),
      jsx('span', { className: 'vixi-pay-amount', children: p.charged || p.amount }),
      jsx(PanelPill, { tone: TONE[p.status] || 'muted', children: STATUSES.includes(p.status) ? t(`status.${p.status}`) : p.status })
    ]
  })
}

function rowsOf(table) {
  return Object.entries(table || {}).map(([key, value]) => ({ key, value: String(value) }))
}

function LimitsDialog({ t, data, open, onClose }) {
  const s = data.settings
  const [perPurchase, setPerPurchase] = useState(s.per_purchase_limit)
  const [monthly, setMonthly] = useState(s.monthly_limit)
  const [merchants, setMerchants] = useState(rowsOf(s.merchant_limits))
  const [categories, setCategories] = useState(rowsOf(s.category_limits))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const update = (list, set, i, patch) => set(list.map((row, j) => (j === i ? { ...row, ...patch } : row)))
  const table = list => Object.fromEntries(list.filter(row => row.key.trim()).map(row => [row.key.trim(), row.value.trim()]))
  const unusedCategory = data.category_choices.find(c => !categories.some(row => row.key === c))

  const save = async () => {
    setSaving(true)
    setError('')
    try {
      await rest('/limits', { method: 'PUT', body: {
        per_purchase_limit: perPurchase.trim(), monthly_limit: monthly.trim(),
        merchant_limits: table(merchants), category_limits: table(categories)
      } })
      host.notify({ kind: 'success', message: t('saved') })
      refresh()
      onClose()
    } catch (err) {
      setError(failure(err).detail || t('saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const amountInput = (value, onChange, label) => jsx(Input, {
    inputMode: 'decimal', placeholder: t('noLimit'), 'aria-label': label, value, onChange: e => onChange(e.target.value)
  })
  const removeButton = onClick => jsx(Button, { variant: 'ghost', size: 'sm', onClick, children: t('remove') })

  return jsx(Dialog, {
    open, onOpenChange: next => { if (!next) onClose() },
    children: jsxs(DialogContent, { children: [
      jsxs(DialogHeader, { children: [
        jsx(DialogTitle, { children: t('editTitle') }),
        jsx(DialogDescription, { children: t('editBody') })
      ] }),
      jsxs('div', { className: 'vixi-pay-two', children: [
        jsxs('div', { children: [jsx('label', { className: 'vixi-pay-note', children: `${t('perPurchase')} (${data.currency})` }), amountInput(perPurchase, setPerPurchase, t('perPurchase'))] }),
        jsxs('div', { children: [jsx('label', { className: 'vixi-pay-note', children: `${t('monthly')} (${data.currency})` }), amountInput(monthly, setMonthly, t('monthly'))] })
      ] }),
      jsx(PanelSectionLabel, { children: t('merchants') }),
      ...merchants.map((row, i) => jsxs('div', { className: 'vixi-pay-form', children: [
        jsx(Input, { placeholder: t('merchant'), 'aria-label': t('merchant'), value: row.key, onChange: e => update(merchants, setMerchants, i, { key: e.target.value }) }),
        amountInput(row.value, v => update(merchants, setMerchants, i, { value: v }), t('amount')),
        removeButton(() => setMerchants(merchants.filter((_, j) => j !== i)))
      ] }, `m${i}`)),
      jsx(Button, { variant: 'outline', size: 'sm', onClick: () => setMerchants([...merchants, { key: '', value: '' }]), children: t('addMerchant') }),
      jsx(PanelSectionLabel, { children: t('categories') }),
      ...categories.map((row, i) => jsxs('div', { className: 'vixi-pay-form', children: [
        jsxs(Select, { value: row.key, onValueChange: v => update(categories, setCategories, i, { key: v }), children: [
          jsx(SelectTrigger, { 'aria-label': t('category'), children: jsx(SelectValue, {}) }),
          jsx(SelectContent, { children: data.category_choices
            .filter(c => c === row.key || !categories.some(other => other.key === c))
            .map(c => jsx(SelectItem, { value: c, children: t(`cat.${c}`) }, c)) })
        ] }),
        amountInput(row.value, v => update(categories, setCategories, i, { value: v }), t('amount')),
        removeButton(() => setCategories(categories.filter((_, j) => j !== i)))
      ] }, `c${i}`)),
      unusedCategory
        ? jsx(Button, { variant: 'outline', size: 'sm', onClick: () => setCategories([...categories, { key: unusedCategory, value: '' }]), children: t('addCategory') })
        : null,
      error ? jsx('p', { className: 'vixi-pay-error', role: 'alert', children: error }) : null,
      jsxs(DialogFooter, { children: [
        jsx(Button, { variant: 'outline', onClick: onClose, children: t('cancel') }),
        jsx(Button, { disabled: saving, onClick: save, children: t('save') })
      ] })
    ] })
  })
}

/** The page's stylesheet, added the first time the page renders (never at register: an off or
 *  unvisited page leaves the document alone) and removed when the plugin unloads. */
function ensureStyle() {
  if (style && style.isConnected) return
  style = document.createElement('style')
  style.dataset.plugin = ID
  style.textContent = CSS
  document.head.append(style)
}

function PaymentsPage() {
  ensureStyle()
  const t = usePluginI18n(ID)
  const [editing, setEditing] = useState(false)
  const query = useQuery({ queryKey: KEY, queryFn: () => rest('/overview'), retry: false, refetchInterval: 20_000 })
  const data = query.data
  const missing = query.error && failure(query.error).status === 404

  let body
  if (missing) {
    body = jsx(PanelEmpty, { icon: 'credit-card', title: t('unavailable'), description: t('unavailableBody') })
  } else if (query.error) {
    body = jsx(PanelEmpty, {
      icon: 'warning', title: t('loadFailed'), description: failure(query.error).detail,
      action: jsx(Button, { variant: 'outline', size: 'sm', onClick: () => query.refetch(), children: t('retry') })
    })
  } else if (!data) {
    body = jsx(Loader, {})
  } else {
    body = jsxs('div', { className: 'vixi-pay-scroll', children: [
      data.mode === 'test' ? jsx('p', { className: 'vixi-pay-note', children: t('testNote') }) : null,
      jsx(PanelSectionLabel, { children: t('thisMonth') }),
      jsxs('div', { className: 'vixi-pay-cards', children: [
        jsx(Meter, { t, label: t('monthly'), bar: data.month }),
        jsx(Meter, { t, label: t('perPurchase'), bar: { spent: data.per_purchase_limit || t('noLimit'), limit: null, fraction: null },
          note: data.per_purchase_limit ? t('perPurchaseNote') : '' })
      ] }),
      data.merchants.length ? jsx(PanelSectionLabel, { children: t('merchants') }) : null,
      data.merchants.length ? jsx('div', { className: 'vixi-pay-cards', children: data.merchants.map(m => jsx(Meter, { t, label: m.domain, bar: m }, m.domain)) }) : null,
      data.categories.length ? jsx(PanelSectionLabel, { children: t('categories') }) : null,
      data.categories.length ? jsx('div', { className: 'vixi-pay-cards', children: data.categories.map(c => jsx(Meter, { t, label: t(`cat.${c.category}`), bar: c }, c.category)) }) : null,
      jsx(PanelSectionLabel, { children: t('purchases') }),
      data.purchases.length
        ? data.purchases.map(p => jsx(PurchaseRow, { t, p }, p.id))
        : jsx(PanelEmpty, { icon: 'credit-card', title: t('noPurchases'), description: t('noPurchasesBody') })
    ] })
  }

  return jsxs('div', {
    className: 'vixi-pay-page',
    children: [
      jsx(PanelHeader, {
        title: t('payments'),
        subtitle: t('subtitle'),
        meta: data ? jsx(PanelPill, { tone: data.mode === 'live' ? 'warn' : 'muted', children: data.mode === 'live' ? t('liveMode') : t('testMode') }) : null,
        actions: data ? jsx(Button, { variant: 'outline', size: 'sm', onClick: () => setEditing(true), children: t('editLimits') }) : null
      }),
      body,
      data && editing ? jsx(LimitsDialog, { t, data, open: editing, onClose: () => setEditing(false) }) : null
    ]
  })
}

export default {
  id: ID,
  name: 'Vixi Payments',
  description: 'The payments ledger: spending limits, this month’s spend and every purchase Vixi asked to make.',
  defaultEnabled: false,
  register(ctx) {
    rest = ctx.rest
    ctx.i18n.register(LOCALES)
    ctx.onDispose(() => {
      style?.remove()
      style = null
    })
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx(PaymentsPage, {}) })
    // The rail reads a plain label: register it again in the new language when the locale changes.
    const nav = () => ctx.register({
      id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: ctx.i18n.t('payments'), codicon: 'credit-card' }
    })
    let dropNav = nav()
    ctx.i18n.onLocaleChange(() => {
      dropNav()
      dropNav = nav()
    })
  }
}
