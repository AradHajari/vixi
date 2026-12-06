// Settings → Memory → Persistent memory, when `memory.provider` is `vixi_scoped`: Vixi scoped memory's
// screen. Browse scopes, open one to edit its facts (pin, edit, keep-until, private, archive, restore,
// delete) and its where-you-left-off note, approve or reject queued facts, export everything. Server
// truth lives in the backend store (/api/plugins/vixi_scoped); this is a react-query cache of it,
// refetched after every write. Built from upstream's settings primitives so classic and redesigned
// shells both render it natively.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useMemo, useState } from 'react'

import { ListRow, Pill, SettingsSection, ToggleRow } from '@/app/settings/primitives'
import { useSettingsRequestScope } from '@/app/settings/profile-scope'
import { SettingsCard, SettingsEmptyRow, SettingsGroup } from '@/app/settings/settings-card'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Textarea } from '@/components/ui/textarea'
import { Tip } from '@/components/ui/tooltip'
import { type ProfileScope, profileScopeKey } from '@/hermes'
import { registerPluginLocales, usePluginI18n } from '@/i18n'
import { downloadTextFile } from '@/lib/download-text'
import { Archive, ArchiveOff, Brain, Check, ChevronLeft, Download, Pencil, Pin, Plus, Trash2 } from '@/lib/icons'
import { confirm } from '@/store/confirm'
import { notifyError } from '@/store/notifications'
import { usePortalShell } from '@/store/shell-variant'

import {
  addScopedFact,
  clearScopedNote,
  deleteScopedFact,
  exportScopedMemory,
  getScopedMemory,
  resolveScopedProposal,
  saveScopedSettings,
  type ScopedFact,
  type ScopedMemoryState,
  ScopedMemoryUnavailableError,
  type ScopedProposal,
  type ScopedScope,
  type ScopedSettings,
  setScopedNote,
  updateScope,
  updateScopedFact
} from './scoped-memory-api'
import { SCOPED_MEMORY_I18N_ID, SCOPED_MEMORY_LOCALES, type ScopedMemoryMessages } from './scoped-memory-i18n'

export const PROVIDER = 'vixi_scoped'

registerPluginLocales(SCOPED_MEMORY_I18N_ID, SCOPED_MEMORY_LOCALES)

type CopyKey = `kinds.${ScopedScope['kind']}` | keyof ScopedMemoryMessages
type Translate = (key: CopyKey, ...args: unknown[]) => string

/** The screen's strings in the app's language (upstream plugin i18n; English fallback). */
function useCopy(): Translate {
  return usePluginI18n(SCOPED_MEMORY_I18N_ID) as Translate
}

const queryKey = (scope?: ProfileScope) => ['vixi', 'scoped-memory', profileScopeKey(scope)] as const

/** `2027-01-31T…` -> a short local date. */
function shortDate(iso: null | string | undefined): string {
  if (!iso) {
    return ''
  }

  const date = new Date(iso)

  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { dateStyle: 'medium' })
}

/** `Sam`, `website` -> `“Sam”, “website”`. */
function quoted(names: string[]): string {
  return names.map(name => `“${name}”`).join(', ')
}

/** Run one write, report a refusal, then re-read the store. */
function useWrite(scope: ProfileScope) {
  const client = useQueryClient()
  const t = useCopy()

  return async (write: () => Promise<unknown>): Promise<boolean> => {
    try {
      await write()

      return true
    } catch (error) {
      notifyError(error, t('actionFailed'))

      return false
    } finally {
      await client.invalidateQueries({ queryKey: queryKey(scope) })
    }
  }
}

/** A titled block: grouped card in the redesign, a classic section otherwise. */
function Block({ children, title }: { children: ReactNode; title: string }) {
  return usePortalShell() ? (
    <SettingsGroup title={title}>
      <SettingsCard>{children}</SettingsCard>
    </SettingsGroup>
  ) : (
    <SettingsSection icon={Brain} title={title}>
      {children}
    </SettingsSection>
  )
}

function ProposalRow({
  proposal,
  run,
  scope,
  target
}: {
  proposal: ScopedProposal
  run: Runner
  scope: ProfileScope
  target?: ScopedScope
}) {
  const t = useCopy()
  const where = target ? `${target.name} (${t(`kinds.${target.kind}`)})` : proposal.scope
  const origin =
    proposal.action === 'move'
      ? 'MEMORY.md'
      : proposal.origin === 'session_end'
        ? t('originSessionEnd')
        : proposal.origin

  return (
    <ListRow
      action={
        <>
          <Button onClick={() => run(() => resolveScopedProposal(scope, proposal.id, true))} size="sm" type="button">
            <Check className="size-3.5" />
            {t('approve')}
          </Button>
          <Button
            onClick={() => run(() => resolveScopedProposal(scope, proposal.id, false))}
            size="sm"
            type="button"
            variant="outline"
          >
            {t('reject')}
          </Button>
        </>
      }
      description={t('proposalTarget', where, origin)}
      title={proposal.text}
    />
  )
}

type Runner = (write: () => Promise<unknown>) => Promise<boolean>

function ScopeRow({ onOpen, scope }: { onOpen: () => void; scope: ScopedScope }) {
  const t = useCopy()

  const description = [
    t('counts', scope.counts.active, scope.counts.archived + scope.counts.expired),
    scope.note ? t('leftOff', scope.note.text) : ''
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <ListRow
      action={
        <Button onClick={onOpen} size="sm" type="button" variant="outline">
          {t('open')}
        </Button>
      }
      description={<span className="line-clamp-2">{description}</span>}
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <span className="truncate">{scope.name}</span>
          <Pill>{t(`kinds.${scope.kind}`)}</Pill>
          {scope.archived && <Pill tone="warn">{t('archivedScope')}</Pill>}
          {!scope.archived && (scope.broad_names?.length ?? 0) > 0 && (
            <Pill title={t('broadNames', quoted(scope.broad_names ?? []))} tone="warn">
              {t('broadPill')}
            </Pill>
          )}
        </span>
      }
    />
  )
}

function ScopeList({ onOpen, state }: { onOpen: (id: string) => void; state: ScopedMemoryState }) {
  const t = useCopy()
  const [filter, setFilter] = useState('')
  const needle = filter.trim().toLowerCase()

  const visible = state.scopes.filter(
    scope => !needle || [scope.name, scope.id, ...scope.aliases].some(name => name.toLowerCase().includes(needle))
  )

  return (
    <Block title={t('scopesTitle')}>
      {state.scopes.length > 6 && (
        <div className="py-3">
          <Input
            aria-label={t('filterPlaceholder')}
            onChange={event => setFilter(event.target.value)}
            placeholder={t('filterPlaceholder')}
            value={filter}
          />
        </div>
      )}
      {state.scopes.length === 0 ? (
        <SettingsEmptyRow title={t('noScopes')} />
      ) : visible.length === 0 ? (
        <SettingsEmptyRow title={t('noMatches')} />
      ) : (
        visible.map(scope => <ScopeRow key={scope.id} onOpen={() => onOpen(scope.id)} scope={scope} />)
      )}
    </Block>
  )
}

function FactEditor({
  fact,
  onDone,
  run,
  scope
}: {
  fact: ScopedFact
  onDone: () => void
  run: Runner
  scope: ProfileScope
}) {
  const t = useCopy()
  const [text, setText] = useState(fact.text)
  const [until, setUntil] = useState(fact.until ? fact.until.slice(0, 10) : '')
  const [sensitive, setSensitive] = useState(fact.sensitivity === 'sensitive')

  const save = async () => {
    const ok = await run(() =>
      updateScopedFact(scope, fact.id, {
        sensitivity: sensitive ? 'sensitive' : 'normal',
        text: text.trim(),
        until: until || null
      })
    )

    if (ok) {
      onDone()
    }
  }

  return (
    <div className="grid gap-2 py-3">
      <Textarea aria-label={t('edit')} onChange={event => setText(event.target.value)} value={text} />
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 text-[length:var(--conversation-caption-font-size)]">
          {t('untilLabel')}
          <Input
            aria-label={t('untilLabel')}
            className="w-40"
            onChange={event => setUntil(event.target.value)}
            type="date"
            value={until}
          />
        </label>
        <label className="inline-flex items-center gap-2 text-[length:var(--conversation-caption-font-size)]">
          <Checkbox
            aria-label={t('sensitiveLabel')}
            checked={sensitive}
            onCheckedChange={value => setSensitive(value === true)}
          />
          {t('sensitiveLabel')}
        </label>
        <span className="ml-auto flex gap-2">
          <Button disabled={!text.trim()} onClick={save} size="sm" type="button">
            {t('save')}
          </Button>
          <Button onClick={onDone} size="sm" type="button" variant="outline">
            {t('cancel')}
          </Button>
        </span>
      </div>
    </div>
  )
}

function factMeta(fact: ScopedFact, t: Translate): ReactNode {
  const pills: ReactNode[] = []

  if (fact.pinned) {
    pills.push(<Pill key="pin">{t('pinned')}</Pill>)
  }

  if (fact.sensitivity === 'sensitive') {
    pills.push(
      <Pill key="private" tone="warn">
        {t('sensitive')}
      </Pill>
    )
  }

  if (fact.status === 'expired') {
    pills.push(<Pill key="expired">{t('expired')}</Pill>)
  } else if (fact.until) {
    pills.push(<Pill key="until">{t('expires', shortDate(fact.until))}</Pill>)
  }

  if (fact.status === 'archived') {
    pills.push(<Pill key="archived">{t('archived')}</Pill>)
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {pills}
      {fact.hits > 0 && <span>{t('used', fact.hits)}</span>}
    </span>
  )
}

function FactRow({ fact, run, scope }: { fact: ScopedFact; run: Runner; scope: ProfileScope }) {
  const t = useCopy()
  const [editing, setEditing] = useState(false)
  const live = fact.status === 'active'

  if (editing) {
    return <FactEditor fact={fact} onDone={() => setEditing(false)} run={run} scope={scope} />
  }

  const remove = async () => {
    const ok = await confirm({
      cancelLabel: t('cancel'),
      confirmLabel: t('delete'),
      description: t('deleteConfirmBody'),
      destructive: true,
      title: t('deleteConfirmTitle')
    })

    if (ok) {
      await run(() => deleteScopedFact(scope, fact.id))
    }
  }

  return (
    <ListRow
      action={
        <>
          {live && (
            <Tip label={fact.pinned ? t('unpin') : t('pin')}>
              <Button
                aria-label={fact.pinned ? t('unpin') : t('pin')}
                aria-pressed={fact.pinned}
                onClick={() => run(() => updateScopedFact(scope, fact.id, { pinned: !fact.pinned }))}
                size="xs"
                type="button"
                variant="ghost"
              >
                <Pin />
              </Button>
            </Tip>
          )}
          <Tip label={t('edit')}>
            <Button aria-label={t('edit')} onClick={() => setEditing(true)} size="xs" type="button" variant="ghost">
              <Pencil />
            </Button>
          </Tip>
          <Tip label={live ? t('archive') : t('restore')}>
            <Button
              aria-label={live ? t('archive') : t('restore')}
              onClick={() =>
                run(() =>
                  updateScopedFact(scope, fact.id, live ? { status: 'archived' } : { status: 'active', until: null })
                )
              }
              size="xs"
              type="button"
              variant="ghost"
            >
              {live ? <Archive /> : <ArchiveOff />}
            </Button>
          </Tip>
          <Tip label={t('delete')}>
            <Button aria-label={t('delete')} onClick={remove} size="xs" type="button" variant="ghost">
              <Trash2 />
            </Button>
          </Tip>
        </>
      }
      description={factMeta(fact, t)}
      title={<span className="whitespace-pre-wrap">{fact.text}</span>}
    />
  )
}

function NoteRow({ run, scope, scoped }: { run: Runner; scope: ProfileScope; scoped: ScopedScope }) {
  const t = useCopy()
  const [draft, setDraft] = useState<null | string>(null)

  if (draft !== null) {
    return (
      <div className="grid gap-2 py-3">
        <Textarea aria-label={t('noteTitle')} onChange={event => setDraft(event.target.value)} value={draft} />
        <span className="flex justify-end gap-2">
          <Button
            disabled={!draft.trim()}
            onClick={async () => (await run(() => setScopedNote(scope, scoped.id, draft.trim()))) && setDraft(null)}
            size="sm"
            type="button"
          >
            {t('save')}
          </Button>
          <Button onClick={() => setDraft(null)} size="sm" type="button" variant="outline">
            {t('cancel')}
          </Button>
        </span>
      </div>
    )
  }

  return (
    <ListRow
      action={
        <>
          <Button onClick={() => setDraft(scoped.note?.text ?? '')} size="sm" type="button" variant="outline">
            <Pencil className="size-3.5" />
            {t('editNote')}
          </Button>
          {scoped.note && (
            <Button onClick={() => run(() => clearScopedNote(scope, scoped.id))} size="sm" type="button" variant="text">
              {t('clearNote')}
            </Button>
          )}
        </>
      }
      description={scoped.note ? scoped.note.text : t('noteEmpty')}
      hint={scoped.note ? shortDate(scoped.note.updated) : undefined}
      title={t('noteTitle')}
    />
  )
}

function ScopeHeader({ run, scope, scoped }: { run: Runner; scope: ProfileScope; scoped: ScopedScope }) {
  const t = useCopy()
  const [name, setName] = useState(scoped.name)
  const [aliases, setAliases] = useState(scoped.aliases.join(', '))

  const dirty = name.trim() !== scoped.name || aliases !== scoped.aliases.join(', ')

  const save = () =>
    run(() =>
      updateScope(scope, scoped.id, {
        aliases: aliases
          .split(',')
          .map(alias => alias.trim())
          .filter(Boolean),
        name: name.trim()
      })
    )

  return (
    <>
      <ListRow
        action={<Input aria-label={t('nameLabel')} onChange={event => setName(event.target.value)} value={name} />}
        hint={scoped.id}
        title={t('nameLabel')}
      />
      <ListRow
        action={
          <Input aria-label={t('aliasesLabel')} onChange={event => setAliases(event.target.value)} value={aliases} />
        }
        description={t('aliasesHint')}
        title={t('aliasesLabel')}
      />
      {(scoped.broad_names?.length ?? 0) > 0 && (
        <ListRow description={t('broadNames', quoted(scoped.broad_names ?? []))} title={t('broadPill')} />
      )}
      {dirty && (
        <ListRow
          action={
            <Button onClick={save} size="sm" type="button">
              {t('save')}
            </Button>
          }
          title=""
        />
      )}
      <ListRow
        action={
          <Button
            onClick={() => run(() => updateScope(scope, scoped.id, { archived: !scoped.archived }))}
            size="sm"
            type="button"
            variant="outline"
          >
            {scoped.archived ? <ArchiveOff className="size-3.5" /> : <Archive className="size-3.5" />}
            {scoped.archived ? t('restoreScope') : t('archiveScope')}
          </Button>
        }
        description={t('archiveScopeBody')}
        title={scoped.archived ? t('restoreScope') : t('archiveScope')}
      />
    </>
  )
}

function AddFactRow({ run, scope, scopeId }: { run: Runner; scope: ProfileScope; scopeId: string }) {
  const t = useCopy()
  const [text, setText] = useState('')

  const add = async () => {
    if (text.trim() && (await run(() => addScopedFact(scope, { scope: scopeId, text: text.trim() })))) {
      setText('')
    }
  }

  return (
    <div className="flex items-center gap-2 py-3">
      <Input
        aria-label={t('addPlaceholder')}
        className="flex-1"
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            void add()
          }
        }}
        placeholder={t('addPlaceholder')}
        value={text}
      />
      <Button disabled={!text.trim()} onClick={add} size="sm" type="button">
        <Plus className="size-3.5" />
        {t('add')}
      </Button>
    </div>
  )
}

type FactView = 'active' | 'archived'

function ScopeDetail({
  onBack,
  run,
  scope,
  scoped,
  state
}: {
  onBack: () => void
  run: Runner
  scope: ProfileScope
  scoped: ScopedScope
  state: ScopedMemoryState
}) {
  const t = useCopy()
  const [view, setView] = useState<FactView>('active')
  const facts = state.facts.filter(fact => fact.scope === scoped.id)
  const shown = facts.filter(fact => (view === 'active' ? fact.status === 'active' : fact.status !== 'active'))

  return (
    <>
      <div className="mb-3">
        <Button onClick={onBack} size="sm" type="button" variant="ghost">
          <ChevronLeft className="size-3.5" />
          {t('back')}
        </Button>
      </div>
      <Block title={scoped.name}>
        <ScopeHeader key={scoped.updated} run={run} scope={scope} scoped={scoped} />
        <NoteRow run={run} scope={scope} scoped={scoped} />
      </Block>
      <Block title={t('factsTitle')}>
        <ListRow
          title={
            <SegmentedControl<FactView>
              onChange={setView}
              options={[
                { id: 'active', label: t('counts', facts.filter(f => f.status === 'active').length, 0) },
                { id: 'archived', label: t('archivedFactsTitle') }
              ]}
              sizing="content"
              value={view}
            />
          }
          wide
        />
        {shown.length === 0 ? (
          <SettingsEmptyRow title={t('noFacts')} />
        ) : (
          shown.map(fact => <FactRow fact={fact} key={`${fact.id}:${fact.updated}`} run={run} scope={scope} />)
        )}
        {view === 'active' && <AddFactRow run={run} scope={scope} scopeId={scoped.id} />}
      </Block>
    </>
  )
}

function Options({ run, scope, settings }: { run: Runner; scope: ProfileScope; settings: ScopedSettings }) {
  const t = useCopy()
  const set = (values: Partial<ScopedSettings>) => run(() => saveScopedSettings(scope, values))

  const exportAll = () =>
    run(async () => {
      const { export: doc } = await exportScopedMemory(scope)
      downloadTextFile('vixi-scoped-memory.json', JSON.stringify(doc, null, 2), 'application/json')
    })

  return (
    <Block title={t('optionsTitle')}>
      <ToggleRow
        checked={settings.extract_on_session_end}
        description={t('extractBody')}
        label={t('extract')}
        onChange={on => set({ extract_on_session_end: on })}
      />
      <ToggleRow
        checked={settings.review_writes}
        description={t('reviewWritesBody')}
        label={t('reviewWrites')}
        onChange={on => set({ review_writes: on })}
      />
      <ToggleRow
        checked={settings.auto_move_builtin}
        description={t('autoMoveBody')}
        label={t('autoMove')}
        onChange={on => set({ auto_move_builtin: on })}
      />
      <ListRow
        action={
          <Button onClick={exportAll} size="sm" type="button" variant="outline">
            <Download className="size-3.5" />
            {t('exportTitle')}
          </Button>
        }
        description={t('exportBody')}
        title={t('exportTitle')}
      />
    </Block>
  )
}

/** The whole screen for one settings scope (profile or remote connection). */
export function ScopedMemoryPanel({ profile }: { profile?: string }) {
  const t = useCopy()
  const scope = useSettingsRequestScope(profile)
  const query = useQuery({ queryKey: queryKey(scope), queryFn: () => getScopedMemory(scope), retry: false })
  const run = useWrite(scope)
  const [openId, setOpenId] = useState<null | string>(null)
  const state = query.data
  const open = useMemo(() => state?.scopes.find(s => s.id === openId) ?? null, [openId, state])

  if (query.isPending) {
    return null
  }

  if (!state) {
    const unavailable = query.error instanceof ScopedMemoryUnavailableError

    return (
      <Block title={t('title')}>
        <ListRow
          action={
            unavailable ? null : (
              <Button onClick={() => void query.refetch()} size="sm" type="button" variant="outline">
                {t('retry')}
              </Button>
            )
          }
          description={unavailable ? t('unavailable') : undefined}
          title={unavailable ? t('title') : t('loadFailed')}
        />
      </Block>
    )
  }

  return (
    <div data-testid="vixi-scoped-memory">
      {!state.provider_active && (
        <Block title={t('title')}>
          <ListRow description={t('inactiveBody')} title={t('inactiveTitle')} />
        </Block>
      )}
      {state.proposals.length > 0 && (
        <Block title={t('proposalsTitle')}>
          {state.proposals.map(proposal => (
            <ProposalRow
              key={proposal.id}
              proposal={proposal}
              run={run}
              scope={scope}
              target={state.scopes.find(s => s.id === proposal.scope)}
            />
          ))}
        </Block>
      )}
      {open ? (
        <ScopeDetail onBack={() => setOpenId(null)} run={run} scope={scope} scoped={open} state={state} />
      ) : (
        <ScopeList onOpen={setOpenId} state={state} />
      )}
      <Options run={run} scope={scope} settings={state.settings} />
    </div>
  )
}

interface ScopedMemorySlotProps {
  profile?: string
  provider: string
  sectionId: string
  subpage?: string
}

/** Settings > Memory & Context > Persistent memory, below the memory layers, when vixi_scoped is chosen. */
export function ScopedMemorySlot({ profile, provider, sectionId, subpage }: ScopedMemorySlotProps) {
  if (sectionId !== 'memory' || (subpage !== undefined && subpage !== 'persistent') || provider.trim() !== PROVIDER) {
    return null
  }

  return <ScopedMemoryPanel profile={profile} />
}
