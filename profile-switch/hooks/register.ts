import type { EngineInterface, Register } from 'claude-code'

// Claude Code keeps its claude.ai login in this keychain item (beside MCP tokens),
// and the account it describes under `oauthAccount` in ~/.claude.json.
const LOGIN_SERVICE = 'Claude Code-credentials'
// Each saved profile's own copy of its login, one keychain item per profile name.
const PROFILE_SERVICE = 'Claude Code-credentials (profile-switch)'
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const COMPANY_PLANS = ['claude_enterprise', 'claude_team']

export type Kind = 'company' | 'personal'

type OAuthAccount = {
  accountUuid?: string
  organizationUuid?: string
  emailAddress?: string
  organizationName?: string
  organizationType?: string
  [key: string]: unknown
}

type OAuthLogin = { accessToken: string; refreshToken?: string; expiresAt?: number; [key: string]: unknown }

export type Profile = { name: string; kind: Kind; account: OAuthAccount }

export type UsageWindow = { label: string; used: number; resetsAt?: string }
export type Usage = { windows: UsageWindow[]; spend?: { used: number; limit: number; currency: string } }

const WINDOWS: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: '7-day',
  seven_day_opus: '7-day Opus',
  seven_day_sonnet: '7-day Sonnet',
}

export const kindOf = (account: OAuthAccount): Kind =>
  COMPANY_PLANS.includes(account.organizationType ?? '') ? 'company' : 'personal'

const isSame = (a: OAuthAccount, b: OAuthAccount) =>
  a.accountUuid === b.accountUuid && a.organizationUuid === b.organizationUuid

// The usage endpoint's answer: rolling windows on Pro/Max, a spend cap on Team/Enterprise.
export const parseUsage = (body: unknown): Usage => {
  const data = (body ?? {}) as Record<string, any>
  const windows: UsageWindow[] = []

  for (const [key, label] of Object.entries(WINDOWS)) {
    const window = data[key]
    if (typeof window?.utilization === 'number') {
      windows.push({ label, used: window.utilization, resetsAt: window.resets_at ?? undefined })
    }
  }

  const money = (amount: any) =>
    typeof amount?.amount_minor === 'number' ? amount.amount_minor / 10 ** (amount.exponent ?? 2) : undefined
  const used = money(data.spend?.used)
  const limit = money(data.spend?.limit)
  if (data.spend?.enabled && used !== undefined && limit !== undefined && limit > 0) {
    return { windows, spend: { used, limit, currency: data.spend.used.currency ?? 'USD' } }
  }

  const extra = data.extra_usage
  if (extra?.is_enabled && typeof extra.monthly_limit === 'number' && extra.monthly_limit > 0) {
    const scale = 10 ** (extra.decimal_places ?? 2)

    return {
      windows,
      spend: { used: (extra.used_credits ?? 0) / scale, limit: extra.monthly_limit / scale, currency: extra.currency ?? 'USD' },
    }
  }

  return { windows }
}

const percent = (n: number) => `${Math.round(n)}%`

const money = (n: number, currency: string) =>
  `${currency === 'USD' ? '$' : `${currency} `}${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`

export const untilReset = (iso: string | undefined, now: number) => {
  const at = iso === undefined ? NaN : Date.parse(iso)
  if (Number.isNaN(at)) {
    return ''
  }

  const minutes = Math.max(0, Math.round((at - now) / 60000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const span = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`

  return ` · resets in ${span}`
}

export const usageLines = (usage: Usage, now: number) => {
  const lines = usage.windows.map(
    w => `${w.label}: ${percent(100 - w.used)} left (${percent(w.used)} used)${untilReset(w.resetsAt, now)}`,
  )
  if (usage.spend !== undefined) {
    const { used, limit, currency } = usage.spend
    lines.push(
      `Monthly spend: ${money(limit - used, currency)} left of ${money(limit, currency)} (${percent((used / limit) * 100)} used)`,
    )
  }

  return lines.length === 0 ? ['No usage limits reported'] : lines
}

export const parseArgs = (args: string) => {
  const [verb = '', name, kind] = args.trim().split(/\s+/).filter(Boolean)

  if (verb === '' || verb === 'list') return { action: 'list' as const }
  if (verb === 'help') return { action: 'help' as const }
  if (verb === 'save' || verb === 'add') {
    return { action: 'save' as const, name, kind: kind === 'company' || kind === 'personal' ? (kind as Kind) : undefined }
  }
  if (verb === 'remove' || verb === 'rm') return { action: 'remove' as const, name }

  return { action: 'switch' as const, name: verb }
}

const HELP = [
  '/profile                               list profiles and their remaining usage',
  '/profile <name>                        switch the CLI to that account',
  '/profile save <name> [company|personal] save the account signed in now as a profile',
  '/profile remove <name>                 forget a saved profile',
  '',
  'To add another account: /profile save <name>, then /login with the other account, then /profile save <other>.',
].join('\n')

// Keychain access through `security`, its secrets passed on stdin, never on argv.
export const hex = (text: string) =>
  encodeURIComponent(text).replace(/%([0-9A-F]{2})|[^%]/g, (c, escaped) =>
    escaped === undefined ? c.charCodeAt(0).toString(16).padStart(2, '0') : escaped.toLowerCase(),
  )

const keychainRead = async ($: EngineInterface, service: string, account?: string) => {
  const argv = ['security', 'find-generic-password', '-s', service, ...(account ? ['-a', account] : []), '-w']
  const { exitCode, stdout } = await $.process.run(argv)

  return exitCode === 0 ? stdout.trim() : undefined
}

const keychainWrite = async ($: EngineInterface, service: string, account: string, secret: string) => {
  const quote = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`
  const line = `add-generic-password -U -a ${quote(account)} -s ${quote(service)} -X ${hex(secret)}\n`
  const { exitCode, stderr } = await $.process.run(['security', '-i'], { stdin: line })
  if (exitCode !== 0 || stderr.trim() !== '') {
    throw new Error(`could not write the keychain item ${service}: ${stderr.trim() || `exit ${exitCode}`}`)
  }
}

const keychainDelete = ($: EngineInterface, service: string, account: string) =>
  $.process.run(['security', 'delete-generic-password', '-s', service, '-a', account])

// The account name Claude Code's own item is filed under (the macOS user).
const loginAccount = async ($: EngineInterface) => {
  const { stdout } = await $.process.run(['security', 'find-generic-password', '-s', LOGIN_SERVICE])

  return /"acct"<blob>="([^"]*)"/.exec(stdout)?.[1] ?? (await $.env.get('USER')) ?? 'claude'
}

const configPath = async ($: EngineInterface) => `${await $.env.get('HOME')}/.claude.json`

const readConfig = async ($: EngineInterface) => JSON.parse(await $.fs.read(await configPath($))) as Record<string, unknown>

const readLiveLogin = async ($: EngineInterface) => {
  const raw = await keychainRead($, LOGIN_SERVICE)
  const whole = raw === undefined ? {} : (JSON.parse(raw) as Record<string, unknown>)

  return { whole, login: whole.claudeAiOauth as OAuthLogin | undefined }
}

const readProfiles = async ($: EngineInterface) => ((await $.store.get('profiles')) as Profile[] | undefined) ?? []

const writeProfiles = ($: EngineInterface, profiles: Profile[]) => $.store.set('profiles', profiles)

const readSlot = async ($: EngineInterface, name: string) => {
  const raw = await keychainRead($, PROFILE_SERVICE, name)

  return raw === undefined ? undefined : (JSON.parse(raw) as OAuthLogin)
}

const writeSlot = ($: EngineInterface, name: string, login: OAuthLogin) =>
  keychainWrite($, PROFILE_SERVICE, name, JSON.stringify(login))

// Copy the live login into the active profile's slot: Claude Code rotates its tokens as it refreshes them.
const captureActive = async ($: EngineInterface, profiles: Profile[]) => {
  const account = (await readConfig($)).oauthAccount as OAuthAccount | undefined
  const active = account === undefined ? undefined : profiles.find(p => isSame(p.account, account))
  const { login } = await readLiveLogin($)
  if (active !== undefined && login !== undefined) {
    await writeSlot($, active.name, login)
  }

  return { account, active, login }
}

// An inactive profile's token, refreshed when it has lapsed and saved back to its slot.
const freshToken = async ($: EngineInterface, name: string) => {
  const login = await readSlot($, name)
  if (login === undefined) {
    return undefined
  }
  if ((login.expiresAt ?? 0) > Date.now() + 60_000 || login.refreshToken === undefined) {
    return login.accessToken
  }

  const response = await $.http.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: login.refreshToken, client_id: CLIENT_ID }),
  })
  if (!response.ok) {
    return undefined
  }

  const answer = JSON.parse(response.text) as { access_token: string; refresh_token?: string; expires_in?: number }
  await writeSlot($, name, {
    ...login,
    accessToken: answer.access_token,
    refreshToken: answer.refresh_token ?? login.refreshToken,
    expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000,
  })

  return answer.access_token
}

const fetchUsage = async ($: EngineInterface, token: string | undefined) => {
  if (token === undefined) {
    return 'Signed out: switch to it and /login again'
  }

  try {
    const response = await $.http.fetch(USAGE_URL, {
      headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
    })

    return response.ok ? parseUsage(JSON.parse(response.text)) : `Usage unavailable (HTTP ${response.status})`
  } catch (error) {
    return `Usage unavailable (${error instanceof Error ? error.message : String(error)})`
  }
}

const describeAccount = (account: OAuthAccount) =>
  [account.emailAddress, account.organizationName].filter(Boolean).join(' · ')

const block = (marker: string, title: string, account: OAuthAccount, usage: Usage | string, now: number) =>
  [
    `${marker} ${title} — ${describeAccount(account)}`,
    ...(typeof usage === 'string' ? [usage] : usageLines(usage, now)).map(line => `    ${line}`),
  ].join('\n')

const list = async ($: EngineInterface) => {
  const profiles = await readProfiles($)
  const { account, active, login } = await captureActive($, profiles)
  const now = Date.now()

  const blocks = await Promise.all(
    profiles.map(async p => {
      const isActive = p === active
      const usage = await fetchUsage($, isActive ? login?.accessToken : await freshToken($, p.name))

      return block(isActive ? '●' : '○', `${p.name} (${p.kind})`, p.account, usage, now)
    }),
  )

  if (active === undefined && account !== undefined) {
    const usage = await fetchUsage($, login?.accessToken)
    blocks.unshift(
      block('●', `unsaved (${kindOf(account)})`, account, usage, now) +
        '\n    Save it with /profile save <name> to switch back to it later',
    )
  }

  if (blocks.length === 0) {
    return `Not signed in with a claude.ai account.\n\n${HELP}`
  }

  return `${blocks.join('\n\n')}\n\n● active · /profile <name> to switch · /profile help`
}

const save = async ($: EngineInterface, name: string | undefined, kind: Kind | undefined) => {
  if (name === undefined || !/^[\w.-]+$/.test(name)) {
    return 'Give the profile a name of letters, digits, dots, dashes or underscores: /profile save <name> [company|personal]'
  }

  const account = (await readConfig($)).oauthAccount as OAuthAccount | undefined
  const { login } = await readLiveLogin($)
  if (account === undefined || login === undefined) {
    return 'Not signed in with a claude.ai account: /login first, then save it.'
  }

  // One profile per account: saving it under a new name renames it.
  const profiles = (await readProfiles($)).filter(p => p.name !== name && !isSame(p.account, account))
  const profile: Profile = { name, kind: kind ?? kindOf(account), account }
  await writeSlot($, name, login)
  await writeProfiles($, [...profiles, profile])

  return `Saved ${describeAccount(account)} as "${name}" (${profile.kind}).`
}

const remove = async ($: EngineInterface, name: string | undefined) => {
  const profiles = await readProfiles($)
  if (name === undefined || !profiles.some(p => p.name === name)) {
    return `No profile named "${name ?? ''}".`
  }

  await keychainDelete($, PROFILE_SERVICE, name)
  await writeProfiles($, profiles.filter(p => p.name !== name))

  return `Removed "${name}". Its login stays active if it is the one signed in now.`
}

const switchTo = async ($: EngineInterface, name: string) => {
  const profiles = await readProfiles($)
  const target = profiles.find(p => p.name === name)
  if (target === undefined) {
    return `No profile named "${name}".\n\n${HELP}`
  }

  const { active } = await captureActive($, profiles)
  if (active === target) {
    return `Already on "${name}".`
  }

  const login = await readSlot($, name)
  if (login === undefined) {
    return `"${name}" has no saved login in the keychain: /login with that account and /profile save ${name} again.`
  }

  // Swap only the claude.ai login: MCP servers' tokens in the same item stay.
  const { whole } = await readLiveLogin($)
  await keychainWrite($, LOGIN_SERVICE, await loginAccount($), JSON.stringify({ ...whole, claudeAiOauth: login }))

  const path = await configPath($)
  const config = await readConfig($)
  await $.fs.write(path, `${JSON.stringify({ ...config, oauthAccount: target.account }, null, 2)}\n`)

  return [
    `Switched to "${name}" (${target.kind}) — ${describeAccount(target.account)}.`,
    'New Claude Code sessions use it now. Restart this one to move it over: exit, then `claude -c` resumes this conversation.',
  ].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'profile',
      description: 'Switch Claude account, or show each account’s remaining usage',
      argumentHint: '[name] | save <name> [company|personal] | remove <name>',
    })

    return next(e)
  })

  on('command.run', { command: 'profile' }, async ($, e) => {
    const parsed = parseArgs(e.args)

    try {
      switch (parsed.action) {
        case 'list':
          return { text: await list($) }
        case 'help':
          return { text: HELP }
        case 'save':
          return { text: await save($, parsed.name, parsed.kind) }
        case 'remove':
          return { text: await remove($, parsed.name) }
        case 'switch':
          return { text: await switchTo($, parsed.name) }
      }
    } catch (error) {
      return { text: `profile: ${error instanceof Error ? error.message : String(error)}` }
    }
  })
}
