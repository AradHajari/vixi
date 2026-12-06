// Settings → Vixi Account: the slot upstream gives "Account & Plan" (Nous billing). Shows the Vixi
// account the `vixi` provider is signed in to (name, email, plan, model allowance, models) with links
// to manage plan and account on app.tavix.dev, and sign-in / sign-out. Built from the same settings
// primitives as upstream's pages, so classic and redesigned shells both render it natively.
import { useStore } from '@nanostores/react'
import { VIXI_LINKS } from '@vixi/services'
import type { ReactNode } from 'react'

import { ListRow, SectionHeading, SettingsContent, SettingsSection } from '@/app/settings/primitives'
import { useSettingsRequestScope } from '@/app/settings/profile-scope'
import {
  SettingsCard,
  SettingsCardSkeleton,
  SettingsGroup,
  SettingsOverview,
  SettingsPageDescription
} from '@/app/settings/settings-card'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { openExternalLink } from '@/lib/external-link'
import { BarChart3, ExternalLink, LogIn, Package, Power } from '@/lib/icons'
import { confirm } from '@/store/confirm'
import { notifyError } from '@/store/notifications'
import { $settingsRequestProfile } from '@/store/settings-scope'
import { usePortalShell } from '@/store/shell-variant'

import { type VixiAllowance, type VixiSignedIn, VixiUnavailableError } from './api'
import { VIXI_ACCOUNT_COPY as copy } from './copy'
import { ProviderLogo } from './provider-logo'
import { useVixiAccount } from './use-vixi-account'

/** `{used, limit}` as a fraction and a caption ("$12.50 of $50.00 this month"), or null. */
export function allowanceView(allowance?: null | VixiAllowance): null | { caption: string; fraction: number } {
  const used = Number(allowance?.used)
  const limit = Number(allowance?.limit)

  if (!allowance || !Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) {
    return null
  }

  const unit = String(allowance.unit ?? '').toLowerCase()

  // Money reads "$12.50 of $50.00"; a count names its unit once: "25 of 100 requests".
  const format = (value: number, last = false) =>
    unit === 'usd'
      ? new Intl.NumberFormat(undefined, { currency: 'USD', style: 'currency' }).format(value)
      : `${new Intl.NumberFormat().format(value)}${unit && last ? ` ${unit}` : ''}`

  const period = typeof allowance.period === 'string' && allowance.period ? copy.period(allowance.period) : ''

  return { caption: `${copy.allowanceOf(format(used), format(limit, true))}${period}`, fraction: used / limit }
}

function ExternalButton({ children, url }: { children: ReactNode; url: string }) {
  return (
    <Button onClick={() => openExternalLink(url)} size="sm" type="button" variant="outline">
      {children}
      <ExternalLink className="size-3.5" />
    </Button>
  )
}

function Layout({ children, redesign }: { children: ReactNode; redesign: boolean }) {
  return (
    <SettingsContent>
      <SettingsPageDescription>{copy.intro}</SettingsPageDescription>
      <SectionHeading icon={BarChart3} page title={copy.title} />
      {redesign ? <SettingsOverview>{children}</SettingsOverview> : children}
    </SettingsContent>
  )
}

/** One titled block: a grouped card in the redesign, a classic section otherwise. */
function Block({ children, redesign, title }: { children: ReactNode; redesign: boolean; title: string }) {
  return redesign ? (
    <SettingsGroup title={title}>
      <SettingsCard>{children}</SettingsCard>
    </SettingsGroup>
  ) : (
    <SettingsSection icon={Package} title={title}>
      {children}
    </SettingsSection>
  )
}

function SignedOut({ onSignIn, redesign, signUpUrl }: { onSignIn: () => void; redesign: boolean; signUpUrl: string }) {
  return (
    <Block redesign={redesign} title={copy.accountSection}>
      <ListRow
        action={
          <>
            <Button onClick={onSignIn} size="sm" type="button">
              <LogIn className="size-3.5" />
              {copy.signIn}
            </Button>
            <ExternalButton url={signUpUrl}>{copy.createAccount}</ExternalButton>
          </>
        }
        description={copy.signedOutBody}
        title={
          <span className="inline-flex items-center gap-2">
            <ProviderLogo providerId="vixi" />
            {copy.signedOutTitle}
          </span>
        }
      />
    </Block>
  )
}

function SignedIn({
  account,
  onSignOut,
  redesign
}: {
  account: VixiSignedIn
  onSignOut: () => void
  redesign: boolean
}) {
  const allowance = allowanceView(account.allowance)
  const name = account.user.name || account.user.email || copy.unnamed
  const models = account.models.map(model => model.label || model.id)

  return (
    <>
      <Block redesign={redesign} title={copy.accountSection}>
        <ListRow
          action={<ExternalButton url={account.links.account}>{copy.manageAccount}</ExternalButton>}
          description={account.user.name && account.user.email ? account.user.email : undefined}
          title={
            <span className="inline-flex min-w-0 items-center gap-2">
              <ProviderLogo providerId="vixi" />
              <span className="truncate">{name}</span>
            </span>
          }
        />
        <ListRow
          action={<ExternalButton url={account.links.billing}>{copy.managePlan}</ExternalButton>}
          description={copy.planBody}
          title={copy.planTitle(account.plan)}
        />
      </Block>
      <Block redesign={redesign} title={copy.modelsSection}>
        {allowance && (
          <ListRow
            action={<Progress aria-label={copy.allowanceTitle} className="w-48" value={allowance.fraction} />}
            description={allowance.caption}
            title={copy.allowanceTitle}
          />
        )}
        <ListRow
          description={models.length ? models.join(', ') : copy.modelsFallback}
          title={copy.modelsTitle}
        />
        {account.key_preview && <ListRow description={copy.keyBody} hint={account.key_preview} title={copy.keyTitle} />}
      </Block>
      <Block redesign={redesign} title={copy.signOutSection}>
        <ListRow
          action={
            <Button onClick={onSignOut} size="sm" type="button" variant="outline">
              <Power className="size-3.5" />
              {copy.signOut}
            </Button>
          }
          description={copy.signOutBody}
          title={copy.signOutTitle}
        />
      </Block>
    </>
  )
}

export function VixiAccountSettings() {
  const redesign = usePortalShell()
  const scope = useSettingsRequestScope(useStore($settingsRequestProfile))
  const account = useVixiAccount(scope)

  const signOut = async () => {
    const ok = await confirm({
      cancelLabel: copy.cancel,
      confirmLabel: copy.signOut,
      description: copy.signOutConfirmBody,
      destructive: true,
      title: copy.signOutConfirmTitle
    })

    if (!ok) {
      return
    }

    try {
      await account.signOut()
    } catch (error) {
      notifyError(error, copy.signOutFailed)
    }
  }

  if (account.isPending) {
    return (
      <Layout redesign={redesign}>
        <SettingsCardSkeleton rows={2} />
      </Layout>
    )
  }

  if (account.error || !account.data) {
    const unavailable = account.error instanceof VixiUnavailableError

    return (
      <Layout redesign={redesign}>
        <Block redesign={redesign} title={copy.accountSection}>
          <ListRow
            action={
              <>
                {!unavailable && (
                  <Button onClick={() => void account.refetch()} size="sm" type="button" variant="outline">
                    {copy.retry}
                  </Button>
                )}
                <ExternalButton url={VIXI_LINKS.account}>{copy.manageAccount}</ExternalButton>
              </>
            }
            description={unavailable ? copy.unavailableBody : copy.loadFailedBody}
            title={unavailable ? copy.unavailableTitle : copy.loadFailedTitle}
          />
        </Block>
      </Layout>
    )
  }

  return (
    <Layout redesign={redesign}>
      {account.data.signed_in ? (
        <SignedIn account={account.data} onSignOut={() => void signOut()} redesign={redesign} />
      ) : (
        <SignedOut onSignIn={account.signIn} redesign={redesign} signUpUrl={account.data.links.sign_up} />
      )}
    </Layout>
  )
}
