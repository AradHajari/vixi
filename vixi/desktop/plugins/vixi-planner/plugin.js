// Vixi Planner: the Calendar and Tasks pages.
//
// The desktop half of the vixi-planner agent plugin (vixi/plugins/bundled/vixi_planner), bundled into
// the renderer like upstream's src/plugins/* (apps/desktop/src/contrib/plugins.ts globs vixi/desktop/
// plugins; vixi/UPSTREAM-EDITS.md), so the pages are there without an install or an opt-in. Plain ESM
// with the SDK's own components only (PanelHeader, PanelListRow, SegmentedControl, ConfirmDialog, …):
// no visual language of its own. Data comes from the agent plugin's routes through ctx.rest
// (`/api/plugins/vixi-planner/...`); a backend without them shows the "not available" state.
import {
  Badge, Button, Checkbox, Codicon, ConfirmDialog, Input, PanelEmpty, PanelHeader, PanelListRow,
  PanelSectionLabel, ROUTES_AREA, SegmentedControl, SIDEBAR_NAV_AREA, host, isSubmitEnter, pluginSettingsHref,
  queryClient, useI18n, usePluginI18n, useQuery
} from '@hermes/plugin-sdk'
import { useState } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'

import { LOCALES } from './locales.js'

const ID = 'vixi-planner'
const CONNECTORS = '/capabilities?tab=connectors'

// Disk-style plugins are not scanned by Tailwind: only layout lives here, on the theme's variables.
const CSS = `
.vixi-planner-page{display:flex;flex-direction:column;height:100%;min-height:0;padding:16px 20px 0}
.vixi-planner-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-bottom:24px}
.vixi-planner-day{margin:14px 0 4px}
.vixi-planner-dot{display:inline-block;width:8px;height:8px;border-radius:999px;background:var(--ui-accent)}
.vixi-planner-meta{display:inline-flex;gap:6px;align-items:center;color:var(--ui-text-tertiary);font-variant-numeric:tabular-nums}
.vixi-planner-note{color:var(--ui-text-tertiary);font-size:12px;margin:6px 0}
.vixi-planner-row{display:flex;gap:6px;align-items:center;margin-bottom:10px}
.vixi-planner-row>input[type=text]{flex:1;min-width:0}
.vixi-planner-actions{display:flex;gap:6px;justify-content:center;flex-wrap:wrap}
.vixi-planner-form{display:grid;grid-template-columns:5.5rem 1fr;gap:8px 10px;align-items:center;margin-top:4px}
.vixi-planner-form label{color:var(--ui-text-secondary);font-size:12px}
.vixi-planner-done{color:var(--ui-text-tertiary);text-decoration:line-through}
`

let rest = null
let os = null
let styleEl = null
// The stylesheet goes in when a page first renders, not at boot: an idle plugin leaves the document alone.
const useStyles = () => {
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.textContent = CSS
    document.head.append(styleEl)
  }
}
const api = (path, opts) => rest(path, opts)
const refresh = key => queryClient.invalidateQueries({ queryKey: [ID, key] })
const errorText = err => (err && (err.detail || err.message)) || String(err)
// A backend without the agent plugin answers its routes with 404.
const missing = err => /\b404\b|not found|not enabled/i.test(errorText(err))

// ── dates ─────────────────────────────────────────────────────────────────────────────────────────

const pad = n => String(n).padStart(2, '0')
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const startOfWeek = d => addDays(d, -((d.getDay() + 6) % 7))
const clock = iso => (iso && iso.length > 10 ? iso.slice(11, 16) : '')
const noon = iso => new Date(`${iso.slice(0, 10)}T12:00:00`)
// Dates in the app's chosen language (Settings → Language), not the browser's.
function useDates() {
  const { locale } = useI18n()
  return {
    dayLabel: iso => noon(iso).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' }),
    shortDate: iso => noon(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short' })
  }
}

// ── shared states ─────────────────────────────────────────────────────────────────────────────────

function Unavailable({ t }) {
  return jsx(PanelEmpty, {
    icon: 'plug',
    title: t('unavailableTitle'),
    description: t('unavailableBody'),
    action: jsx(Button, { variant: 'outline', size: 'sm', onClick: () => host.navigate(pluginSettingsHref()), children: t('openSettings') })
  })
}

function ConnectCalendar({ t }) {
  return jsx(PanelEmpty, {
    icon: 'calendar',
    title: t('connectTitle'),
    description: t('connectBody'),
    action: jsxs('div', {
      className: 'vixi-planner-actions',
      children: [
        jsx(Button, { size: 'sm', onClick: () => host.navigate(CONNECTORS), children: t('openConnectors') }),
        jsx(Button, { variant: 'outline', size: 'sm', onClick: () => host.navigate(pluginSettingsHref(ID)), children: t('openSettings') })
      ]
    })
  })
}

// ── Calendar ──────────────────────────────────────────────────────────────────────────────────────

function undoAction(t) {
  return {
    label: t('undo'),
    onClick: async () => {
      try {
        await api('/calendar/undo', { method: 'POST', body: {} })
        host.notify({ kind: 'info', message: t('undone') })
      } catch (err) {
        host.notifyError(err, t('undo'))
      }
      refresh('events')
    }
  }
}

function EventDialog({ t, mode, event, onClose }) {
  const now = new Date()
  const [title, setTitle] = useState(event ? event.title : '')
  const [date, setDate] = useState(event ? event.start.slice(0, 10) : isoDate(now))
  const [time, setTime] = useState(event && !event.all_day ? clock(event.start) : `${pad(Math.min(now.getHours() + 1, 23))}:00`)
  const [minutes, setMinutes] = useState('60')
  const field = (label, input) => [jsx('label', { children: label }, `${label}-l`), jsx(Fragment, { children: input }, label)]
  const moving = mode === 'move'

  const confirm = async () => {
    const start = `${date}T${time}`
    if (moving) {
      await api(`/calendar/events/${encodeURIComponent(event.id)}/move`, { method: 'POST', body: { start } })
    } else {
      await api('/calendar/events', { method: 'POST', body: { title, start, duration_minutes: Number(minutes) || 60 } })
    }
    host.notify({ kind: 'success', message: t(moving ? 'moved' : 'created'), action: undoAction(t) })
    refresh('events')
  }

  return jsx(ConfirmDialog, {
    open: true,
    onClose,
    onConfirm: confirm,
    dismissOnConfirm: true,
    title: t(moving ? 'moveTitle' : 'newEvent'),
    confirmLabel: t(moving ? 'save' : 'create'),
    children: jsx('div', {
      className: 'vixi-planner-form',
      children: [
        ...(moving ? [] : field(t('title'), jsx(Input, { autoFocus: true, value: title, onChange: e => setTitle(e.target.value) }))),
        ...field(t('date'), jsx(Input, { type: 'date', value: date, onChange: e => setDate(e.target.value) })),
        ...field(t('start'), jsx(Input, { type: 'time', value: time, onChange: e => setTime(e.target.value) })),
        ...(moving
          ? []
          : field(t('minutes'), jsx(Input, { type: 'number', min: 5, step: 5, value: minutes, onChange: e => setMinutes(e.target.value) })))
      ]
    })
  })
}

function CancelDialog({ t, event, onClose }) {
  return jsx(ConfirmDialog, {
    open: true,
    destructive: true,
    dismissOnConfirm: true,
    onClose,
    title: t('cancelTitle'),
    description: `${event.title}. ${t('cancelBody')}`,
    confirmLabel: t('cancelEvent'),
    cancelLabel: t('keep'),
    onConfirm: async () => {
      await api(`/calendar/events/${encodeURIComponent(event.id)}`, { method: 'DELETE' })
      host.notify({ kind: 'success', message: t('cancelled'), action: undoAction(t) })
      refresh('events')
    }
  })
}

function EventRow({ t, event, onDialog }) {
  return jsx(PanelListRow, {
    active: false,
    rowKey: event.id,
    onSelect: () => (event.link && os ? os.openExternal(event.link) : null),
    lead: jsx('span', { className: 'vixi-planner-dot', style: event.color ? { background: event.color } : undefined }),
    title: event.location ? `${event.title} · ${event.location}` : event.title,
    meta: jsx('span', {
      className: 'vixi-planner-meta',
      children: event.all_day ? t('allDay') : `${clock(event.start)}–${clock(event.end)}`
    }),
    menuItems: [
      { label: t('move'), icon: 'calendar', onSelect: () => onDialog({ mode: 'move', event }) },
      { label: t('cancelEvent'), icon: 'trash', tone: 'danger', onSelect: () => onDialog({ mode: 'cancel', event }) }
    ]
  })
}

function agenda(t, dayLabel, list, onDialog) {
  const byDay = new Map()
  for (const e of list) {
    const key = e.start.slice(0, 10)
    byDay.set(key, [...(byDay.get(key) || []), e])
  }
  return [...byDay.entries()].map(([day, items]) =>
    jsxs('section', {
      children: [
        jsx(PanelSectionLabel, { className: 'vixi-planner-day', children: dayLabel(day) }),
        ...items.map(e => jsx(EventRow, { t, event: e, onDialog }, e.id))
      ]
    }, day))
}

function CalendarPage() {
  useStyles()
  const t = usePluginI18n(ID)
  const { dayLabel, shortDate } = useDates()
  const [span, setSpan] = useState('week')
  const [anchor, setAnchor] = useState(() => new Date())
  const [dialog, setDialog] = useState(null)
  const first = span === 'week' ? startOfWeek(anchor) : anchor
  const days = span === 'week' ? 7 : 1
  const range = { start: isoDate(first), end: isoDate(addDays(first, days - 1)) }
  const status = useQuery({ queryKey: [ID, 'status'], queryFn: () => api('/status'), retry: false })
  const connected = status.data ? status.data.calendar.connected : []
  const events = useQuery({
    queryKey: [ID, 'events', range.start, range.end],
    queryFn: () => api(`/calendar/events?start=${range.start}&end=${range.end}`),
    enabled: connected.length > 0
  })
  const list = (events.data && events.data.events) || []
  const rangeLabel = days === 1 ? dayLabel(range.start) : `${shortDate(range.start)} – ${shortDate(range.end)}`

  let body = null
  if (status.error) {
    body = missing(status.error) ? jsx(Unavailable, { t }) : jsx('p', { className: 'vixi-planner-note', children: errorText(status.error) })
  } else if (status.data && !connected.length) {
    body = jsx(ConnectCalendar, { t })
  } else if (events.error) {
    body = jsx('p', { className: 'vixi-planner-note', children: `${t('loadFailed')}: ${errorText(events.error)}` })
  } else if (events.data && !list.length) {
    body = jsx(PanelEmpty, { icon: 'calendar', title: t('nothingPlanned'), description: t('nothingPlannedBody') })
  } else if (events.data) {
    body = agenda(t, dayLabel, list, setDialog)
  }

  const errors = (events.data && events.data.errors) || []
  return jsxs('div', {
    className: 'vixi-planner-page',
    children: [
      jsx(PanelHeader, {
        title: t('calendar'),
        subtitle: connected.length ? `${rangeLabel} · ${connected.map(c => c.label).join(' · ')}` : rangeLabel,
        actions: jsxs(Fragment, {
          children: [
            jsx(SegmentedControl, { options: [{ id: 'day', label: t('day') }, { id: 'week', label: t('week') }], value: span, onChange: setSpan }),
            jsx(Button, { variant: 'ghost', size: 'icon-sm', 'aria-label': t('previous'), onClick: () => setAnchor(addDays(anchor, -days)), children: jsx(Codicon, { name: 'chevron-left' }) }),
            jsx(Button, { variant: 'ghost', size: 'icon-sm', 'aria-label': t('next'), onClick: () => setAnchor(addDays(anchor, days)), children: jsx(Codicon, { name: 'chevron-right' }) }),
            jsx(Button, { variant: 'outline', size: 'sm', onClick: () => setAnchor(new Date()), children: t('today') }),
            jsx(Button, { size: 'sm', disabled: !connected.length, onClick: () => setDialog({ mode: 'new' }), children: t('newEvent') })
          ]
        })
      }),
      errors.length ? jsx('p', { className: 'vixi-planner-note', children: `${t('calendarErrors')}: ${errors.join('; ')}` }) : null,
      jsx('div', { className: 'vixi-planner-scroll', children: body }),
      dialog && dialog.mode === 'cancel' ? jsx(CancelDialog, { t, event: dialog.event, onClose: () => setDialog(null) }) : null,
      dialog && dialog.mode !== 'cancel'
        ? jsx(EventDialog, { t, mode: dialog.mode, event: dialog.event, onClose: () => setDialog(null) })
        : null
    ]
  })
}

// ── Tasks ─────────────────────────────────────────────────────────────────────────────────────────

function TaskRow({ t, task }) {
  const { shortDate } = useDates()
  const act = async (path, body, method = 'POST') => {
    try {
      await api(`/tasks/${encodeURIComponent(task.id)}${path}`, { method, body })
    } catch (err) {
      host.notifyError(err, task.title)
    }
    refresh('tasks')
  }
  const due = task.due ? (task.due.length > 10 ? `${shortDate(task.due)} ${clock(task.due)}` : shortDate(task.due)) : ''
  const remove = { label: t('remove'), icon: 'trash', tone: 'danger', onSelect: () => act('', undefined, 'DELETE') }
  return jsx(PanelListRow, {
    active: false,
    rowKey: task.id,
    onSelect: () => null,
    lead: jsx(Checkbox, {
      checked: task.status === 'done',
      'aria-label': task.title,
      onCheckedChange: value => act('/complete', { done: Boolean(value) })
    }),
    title: jsx('span', { className: task.status === 'done' ? 'vixi-planner-done' : undefined, children: task.title }),
    meta: jsxs('span', {
      className: 'vixi-planner-meta',
      children: [
        task.overdue ? jsx(Badge, { variant: 'warn', size: 'xs', children: t('overdue') }, 'o') : null,
        task.snoozed_until ? jsx(Badge, { variant: 'muted', size: 'xs', children: t('snoozed') }, 's') : null,
        due
      ]
    }),
    menuItems: task.status === 'done'
      ? [{ label: t('reopen'), onSelect: () => act('/complete', { done: false }) }, remove]
      : [
          { label: t('snoozeHour'), icon: 'clock', onSelect: () => act('/snooze', { until: '1h' }) },
          { label: t('snoozeTomorrow'), icon: 'clock', onSelect: () => act('/snooze', { until: 'tomorrow' }) },
          { label: t('snoozeWeek'), icon: 'clock', onSelect: () => act('/snooze', { until: '1w' }) },
          remove
        ]
  })
}

function TasksPage() {
  useStyles()
  const t = usePluginI18n(ID)
  const [view, setView] = useState('today')
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const status = useQuery({ queryKey: [ID, 'status'], queryFn: () => api('/status'), retry: false })
  const tasks = useQuery({ queryKey: [ID, 'tasks', view], queryFn: () => api(`/tasks?view=${view}`), enabled: Boolean(status.data) })
  const counts = (tasks.data && tasks.data.counts) || (status.data && status.data.tasks.counts) || {}
  const sync = status.data ? status.data.tasks.sync : 'none'
  const list = (tasks.data && tasks.data.tasks) || []

  const add = async () => {
    if (!title.trim()) return
    try {
      await api('/tasks', { method: 'POST', body: { title, due: due || undefined } })
      setTitle('')
      setDue('')
    } catch (err) {
      host.notifyError(err, t('addTask'))
    }
    refresh('tasks')
    refresh('status')
  }
  const runSync = async () => {
    try {
      await api('/tasks/sync', { method: 'POST' })
      host.notify({ kind: 'success', message: t('synced') })
    } catch (err) {
      host.notifyError(err, t('sync'))
    }
    refresh('tasks')
  }
  const label = (key, n) => (n ? `${t(key)} ${n}` : t(key))

  if (status.error) {
    return jsxs('div', {
      className: 'vixi-planner-page',
      children: [
        jsx(PanelHeader, { title: t('tasks') }),
        missing(status.error) ? jsx(Unavailable, { t }) : jsx('p', { className: 'vixi-planner-note', children: errorText(status.error) })
      ]
    })
  }

  let body = null
  if (tasks.error) {
    body = jsx('p', { className: 'vixi-planner-note', children: `${t('loadFailed')}: ${errorText(tasks.error)}` })
  } else if (tasks.data && !list.length) {
    body = jsx(PanelEmpty, {
      icon: 'checklist',
      title: t('noTasks'),
      description: sync === 'none' ? `${t('noTasksBody')} ${t('syncHint')}` : t('noTasksBody'),
      action: sync === 'none'
        ? jsx(Button, { variant: 'outline', size: 'sm', onClick: () => host.navigate(pluginSettingsHref(ID)), children: t('openSettings') })
        : undefined
    })
  } else {
    body = list.map(task => jsx(TaskRow, { t, task }, task.id))
  }

  return jsxs('div', {
    className: 'vixi-planner-page',
    children: [
      jsx(PanelHeader, {
        title: t('tasks'),
        actions: jsxs(Fragment, {
          children: [
            jsx(SegmentedControl, {
              sizing: 'content',
              value: view,
              onChange: setView,
              options: [
                { id: 'today', label: label('today', counts.today) },
                { id: 'upcoming', label: label('upcoming', counts.upcoming) },
                { id: 'all', label: label('all', counts.all) },
                { id: 'done', label: t('done') }
              ]
            }),
            sync && sync !== 'none' ? jsx(Button, { variant: 'outline', size: 'sm', onClick: runSync, children: t('sync') }) : null
          ]
        })
      }),
      jsxs('div', {
        className: 'vixi-planner-row',
        children: [
          jsx(Input, {
            type: 'text',
            placeholder: t('addTask'),
            value: title,
            onChange: e => setTitle(e.target.value),
            onKeyDown: e => {
              if (isSubmitEnter(e)) add()
            }
          }),
          jsx(Input, { type: 'date', 'aria-label': t('due'), title: t('due'), value: due, onChange: e => setDue(e.target.value), style: { width: '10rem' } }),
          jsx(Button, { size: 'sm', disabled: !title.trim(), onClick: add, children: t('add') })
        ]
      }),
      jsx('div', { className: 'vixi-planner-scroll', children: body })
    ]
  })
}

export default {
  id: ID,
  name: 'Vixi Planner',
  description: 'Calendar and Tasks pages: your agenda, free time and task list, from the Vixi Planner agent plugin.',
  register(ctx) {
    rest = ctx.rest
    os = ctx.os
    ctx.i18n.register(LOCALES)
    ctx.onDispose(() => {
      styleEl?.remove()
      styleEl = null
    })
    ctx.registerMany([
      { id: 'calendar-page', area: ROUTES_AREA, data: { path: '/calendar' }, render: () => jsx(CalendarPage, {}) },
      { id: 'tasks-page', area: ROUTES_AREA, data: { path: '/tasks' }, render: () => jsx(TasksPage, {}) }
    ])
    const registerNav = () =>
      ctx.registerMany([
        { id: 'calendar-nav', area: SIDEBAR_NAV_AREA, order: 40, data: { path: '/calendar', label: ctx.i18n.t('calendar'), codicon: 'calendar' } },
        { id: 'tasks-nav', area: SIDEBAR_NAV_AREA, order: 41, data: { path: '/tasks', label: ctx.i18n.t('tasks'), codicon: 'checklist' } }
      ])
    let disposeNav = registerNav()
    ctx.i18n.onLocaleChange(() => {
      disposeNav()
      disposeNav = registerNav()
    })
  }
}
