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
import { type ProfileScope, profileScopeKey } from '@/hermes'
import { downloadTextFile } from '@/lib/download-text'
import { Archive, ArchiveOff, Brain, Check, ChevronLeft, Download, Pencil, Pin, Plus, Trash2 } from '@/lib/icons'
import { confirm } from '@/store/confirm'
import { notifyError } from '@/store/notifications'
import { usePortalShell } from '@/store/shell-variant'

import { VIXI_SCOPED_MEMORY_COPY as copy } from './copy'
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

export const PROVIDER = 'vixi_scoped'

const queryKey = (scope?: ProfileScope) => ['vixi', 'scoped-memory', profileScopeKey(scope)] as const

/** `2027-01-31T…` -> a short local date. */
function shortDate(iso: null | string | undefined): string {
  if (!iso) {
    return ''
  }

  const date = new Date(iso)

  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { dateStyle: 'medium' })
}

/** Run one write, report a refusal, then re-read the store. */
function useWrite(scope: ProfileScope) {
  const client = useQueryClient()

  return async (write: () => Promise<unknown>): Promise<boolean> => {
    try {
      await write()

      return true
    } catch (error) {
      notifyError(error, copy.actionFailed)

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

function ProposalRow({ proposal, run, scope }: { proposal: ScopedProposal; run: Runner; scope: ProfileScope }) {
  const origin = proposal.action === 'move' ? 'MEMORY.md' : proposal.origin.replace('_', ' ')

  return (
    <ListRow
      action={
        <>
          <Button onClick={() => run(() => resolveScopedProposal(scope, proposal.id, true))} size="sm" type="button">
            <Check className="size-3.5" />
            {copy.approve}
          </Button>
          <Button
            onClick={() => run(() => resolveScopedProposal(scope, proposal.id, false))}
            size="sm"
            type="button"
            variant="outline"
          >
            {copy.reject}
          </Button>
        </>
      }
      description={copy.proposalTarget(proposal.scope, origin)}
      title={proposal.text}
    />
  )
}

type Runner = (write: () => Promise<unknown>) => Promise<boolean>

function ScopeRow({ onOpen, scope }: { onOpen: () => void; scope: ScopedScope }) {
  const description = [
    copy.counts(scope.counts.active, scope.counts.archived + scope.counts.expired),
    scope.note ? copy.leftOff(scope.note.text) : ''
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <ListRow
      action={
        <Button onClick={onOpen} size="sm" type="button" variant="outline">
          {copy.open}
        </Button>
      }
      description={<span className="line-clamp-2">{description}</span>}
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <span className="truncate">{scope.name}</span>
          <Pill>{copy.kinds[scope.kind] ?? scope.kind}</Pill>
          {scope.archived && <Pill tone="warn">{copy.archivedScope}</Pill>}
        </span>
      }
    />
  )
}

function ScopeList({ onOpen, state }: { onOpen: (id: string) => void; state: ScopedMemoryState }) {
  const [filter, setFilter] = useState('')
  const needle = filter.trim().toLowerCase()

  const visible = state.scopes.filter(
    scope =>
      !needle ||
      [scope.name, scope.id, ...scope.aliases].some(name => name.toLowerCase().includes(needle))
  )

  return (
    <Block title={copy.scopesTitle}>
      {state.scopes.length > 6 && (
        <ListRow
          title={
            <Input
              aria-label={copy.filterPlaceholder}
              onChange={event => setFilter(event.target.value)}
              placeholder={copy.filterPlaceholder}
              value={filter}
            />
          }
          wide
        />
      )}
      {state.scopes.length === 0 ? (
        <SettingsEmptyRow title={copy.noScopes} />
      ) : visible.length === 0 ? (
        <SettingsEmptyRow title={copy.noMatches} />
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
      <Textarea aria-label={copy.edit} onChange={event => setText(event.target.value)} value={text} />
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 text-[length:var(--conversation-caption-font-size)]">
          {copy.untilLabel}
          <Input
            aria-label={copy.untilLabel}
            className="w-40"
            onChange={event => setUntil(event.target.value)}
            type="date"
            value={until}
          />
        </label>
        <label className="inline-flex items-center gap-2 text-[length:var(--conversation-caption-font-size)]">
          <Checkbox
            aria-label={copy.sensitiveLabel}
            checked={sensitive}
            onCheckedChange={value => setSensitive(value === true)}
          />
          {copy.sensitiveLabel}
        </label>
        <span className="ml-auto flex gap-2">
          <Button disabled={!text.trim()} onClick={save} size="sm" type="button">
            {copy.save}
          </Button>
          <Button onClick={onDone} size="sm" type="button" variant="outline">
            {copy.cancel}
          </Button>
        </span>
      </div>
    </div>
  )
}

function factMeta(fact: ScopedFact): ReactNode {
  const pills: ReactNode[] = []

  if (fact.pinned) {
    pills.push(<Pill key="pin">{copy.pinned}</Pill>)
  }

  if (fact.sensitivity === 'sensitive') {
    pills.push(
      <Pill key="private" tone="warn">
        {copy.sensitive}
      </Pill>
    )
  }

  if (fact.status === 'expired') {
    pills.push(<Pill key="expired">{copy.expired}</Pill>)
  } else if (fact.until) {
    pills.push(<Pill key="until">{copy.expires(shortDate(fact.until))}</Pill>)
  }

  if (fact.status === 'archived') {
    pills.push(<Pill key="archived">{copy.archived}</Pill>)
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {pills}
      {fact.hits > 0 && <span>{copy.used(fact.hits)}</span>}
    </span>
  )
}

function FactRow({ fact, run, scope }: { fact: ScopedFact; run: Runner; scope: ProfileScope }) {
  const [editing, setEditing] = useState(false)
  const live = fact.status === 'active'

  if (editing) {
    return <FactEditor fact={fact} onDone={() => setEditing(false)} run={run} scope={scope} />
  }

  const remove = async () => {
    const ok = await confirm({
      cancelLabel: copy.cancel,
      confirmLabel: copy.delete,
      description: copy.deleteConfirmBody,
      destructive: true,
      title: copy.deleteConfirmTitle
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
            <Button
              aria-label={fact.pinned ? copy.unpin : copy.pin}
              aria-pressed={fact.pinned}
              onClick={() => run(() => updateScopedFact(scope, fact.id, { pinned: !fact.pinned }))}
              size="xs"
              title={fact.pinned ? copy.unpin : copy.pin}
              type="button"
              variant="ghost"
            >
              <Pin />
            </Button>
          )}
          <Button
            aria-label={copy.edit}
            onClick={() => setEditing(true)}
            size="xs"
            title={copy.edit}
            type="button"
            variant="ghost"
          >
            <Pencil />
          </Button>
          <Button
            aria-label={live ? copy.archive : copy.restore}
            onClick={() =>
              run(() =>
                updateScopedFact(scope, fact.id, live ? { status: 'archived' } : { status: 'active', until: null })
              )
            }
            size="xs"
            title={live ? copy.archive : copy.restore}
            type="button"
            variant="ghost"
          >
            {live ? <Archive /> : <ArchiveOff />}
          </Button>
          <Button aria-label={copy.delete} onClick={remove} size="xs" title={copy.delete} type="button" variant="ghost">
            <Trash2 />
          </Button>
        </>
      }
      description={factMeta(fact)}
      title={<span className="whitespace-pre-wrap">{fact.text}</span>}
    />
  )
}

function NoteRow({ run, scope, scoped }: { run: Runner; scope: ProfileScope; scoped: ScopedScope }) {
  const [draft, setDraft] = useState<null | string>(null)

  if (draft !== null) {
    return (
      <div className="grid gap-2 py-3">
        <Textarea aria-label={copy.noteTitle} onChange={event => setDraft(event.target.value)} value={draft} />
        <span className="flex justify-end gap-2">
          <Button
            disabled={!draft.trim()}
            onClick={async () => (await run(() => setScopedNote(scope, scoped.id, draft.trim()))) && setDraft(null)}
            size="sm"
            type="button"
          >
            {copy.save}
          </Button>
          <Button onClick={() => setDraft(null)} size="sm" type="button" variant="outline">
            {copy.cancel}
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
            {copy.editNote}
          </Button>
          {scoped.note && (
            <Button onClick={() => run(() => clearScopedNote(scope, scoped.id))} size="sm" type="button" variant="text">
              {copy.clearNote}
            </Button>
          )}
        </>
      }
      description={scoped.note ? scoped.note.text : copy.noteEmpty}
      hint={scoped.note ? shortDate(scoped.note.updated) : undefined}
      title={copy.noteTitle}
    />
  )
}

function ScopeHeader({ run, scope, scoped }: { run: Runner; scope: ProfileScope; scoped: ScopedScope }) {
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
        action={<Input aria-label={copy.nameLabel} onChange={event => setName(event.target.value)} value={name} />}
        hint={scoped.id}
        title={copy.nameLabel}
      />
      <ListRow
        action={
          <Input aria-label={copy.aliasesLabel} onChange={event => setAliases(event.target.value)} value={aliases} />
        }
        description={copy.aliasesHint}
        title={copy.aliasesLabel}
      />
      {dirty && (
        <ListRow
          action={
            <Button onClick={save} size="sm" type="button">
              {copy.save}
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
            {scoped.archived ? copy.restoreScope : copy.archiveScope}
          </Button>
        }
        description={copy.archiveScopeBody}
        title={scoped.archived ? copy.restoreScope : copy.archiveScope}
      />
    </>
  )
}

function AddFactRow({ run, scope, scopeId }: { run: Runner; scope: ProfileScope; scopeId: string }) {
  const [text, setText] = useState('')

  const add = async () => {
    if (text.trim() && (await run(() => addScopedFact(scope, { scope: scopeId, text: text.trim() })))) {
      setText('')
    }
  }

  return (
    <ListRow
      action={
        <Button disabled={!text.trim()} onClick={add} size="sm" type="button">
          <Plus className="size-3.5" />
          {copy.add}
        </Button>
      }
      title={
        <Input
          aria-label={copy.addPlaceholder}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              void add()
            }
          }}
          placeholder={copy.addPlaceholder}
          value={text}
        />
      }
    />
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
  const [view, setView] = useState<FactView>('active')
  const facts = state.facts.filter(fact => fact.scope === scoped.id)
  const shown = facts.filter(fact => (view === 'active' ? fact.status === 'active' : fact.status !== 'active'))

  return (
    <>
      <div className="mb-3">
        <Button onClick={onBack} size="sm" type="button" variant="ghost">
          <ChevronLeft className="size-3.5" />
          {copy.back}
        </Button>
      </div>
      <Block title={scoped.name}>
        <ScopeHeader key={scoped.updated} run={run} scope={scope} scoped={scoped} />
        <NoteRow run={run} scope={scope} scoped={scoped} />
      </Block>
      <Block title={copy.factsTitle}>
        <ListRow
          title={
            <SegmentedControl<FactView>
              onChange={setView}
              options={[
                { id: 'active', label: copy.counts(facts.filter(f => f.status === 'active').length, 0) },
                { id: 'archived', label: copy.archivedFactsTitle }
              ]}
              sizing="content"
              value={view}
            />
          }
          wide
        />
        {shown.length === 0 ? (
          <SettingsEmptyRow title={copy.noFacts} />
        ) : (
          shown.map(fact => <FactRow fact={fact} key={`${fact.id}:${fact.updated}`} run={run} scope={scope} />)
        )}
        {view === 'active' && <AddFactRow run={run} scope={scope} scopeId={scoped.id} />}
      </Block>
    </>
  )
}

function Options({ run, scope, settings }: { run: Runner; scope: ProfileScope; settings: ScopedSettings }) {
  const set = (values: Partial<ScopedSettings>) => run(() => saveScopedSettings(scope, values))

  const exportAll = () =>
    run(async () => {
      const { export: doc } = await exportScopedMemory(scope)
      downloadTextFile('vixi-scoped-memory.json', JSON.stringify(doc, null, 2), 'application/json')
    })

  return (
    <Block title={copy.optionsTitle}>
      <ToggleRow
        checked={settings.extract_on_session_end}
        description={copy.extractBody}
        label={copy.extract}
        onChange={on => set({ extract_on_session_end: on })}
      />
      <ToggleRow
        checked={settings.review_writes}
        description={copy.reviewWritesBody}
        label={copy.reviewWrites}
        onChange={on => set({ review_writes: on })}
      />
      <ToggleRow
        checked={settings.auto_move_builtin}
        description={copy.autoMoveBody}
        label={copy.autoMove}
        onChange={on => set({ auto_move_builtin: on })}
      />
      <ListRow
        action={
          <Button onClick={exportAll} size="sm" type="button" variant="outline">
            <Download className="size-3.5" />
            {copy.exportTitle}
          </Button>
        }
        description={copy.exportBody}
        title={copy.exportTitle}
      />
    </Block>
  )
}

/** The whole screen for one settings scope (profile or remote connection). */
export function ScopedMemoryPanel({ profile }: { profile?: string }) {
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
      <Block title={copy.title}>
        <ListRow
          action={
            unavailable ? null : (
              <Button onClick={() => void query.refetch()} size="sm" type="button" variant="outline">
                {copy.retry}
              </Button>
            )
          }
          description={unavailable ? copy.unavailable : undefined}
          title={unavailable ? copy.title : copy.loadFailed}
        />
      </Block>
    )
  }

  return (
    <div data-testid="vixi-scoped-memory">
      {!state.provider_active && (
        <Block title={copy.title}>
          <ListRow description={copy.inactiveBody} title={copy.inactiveTitle} />
        </Block>
      )}
      {state.proposals.length > 0 && (
        <Block title={copy.proposalsTitle}>
          {state.proposals.map(proposal => (
            <ProposalRow key={proposal.id} proposal={proposal} run={run} scope={scope} />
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
