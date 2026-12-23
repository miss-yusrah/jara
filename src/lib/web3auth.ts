'use client'

// One "Connect" button for phone and web, using Jara’s own Web3Auth project
// (Modal v10, Sapphire mainnet, same setup as Action Order): Google / email login creates a wallet, and the same modal
// offers MetaMask, WalletConnect and other external wallets. MiniPay is the exception: its
// built-in wallet is used directly, because Web3Auth's MetaMask SDK breaks inside it.

import type { EIP1193Provider } from 'viem'
import { celo, mainnet } from 'viem/chains'

const CLIENT_ID = process.env.NEXT_PUBLIC_WEB3AUTH_CLIENT_ID ?? ''
const RPC = 'https://forno.celo.org'
const RESUME_KEY = 'jara:w3a-connecting'
// How long a login that left the page (phone redirect) may take to come back and still carry on.
const RESUME_TTL_MS = 10 * 60_000
const SESSION_DAYS = Number(process.env.NEXT_PUBLIC_WEB3AUTH_SESSION_DAYS)
const SESSION_TIME = Number.isFinite(SESSION_DAYS) && SESSION_DAYS > 0 ? Math.round(Math.min(30, SESSION_DAYS) * 86_400) : 0

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDK's types are loaded lazily
type Web3AuthInstance = any
let instance: Web3AuthInstance | null = null
let initPromise: Promise<Web3AuthInstance> | null = null

type Injected = EIP1193Provider & { isMiniPay?: boolean }
const injected = (): Injected | null =>
  typeof window === 'undefined' ? null : ((window as unknown as { ethereum?: Injected }).ethereum ?? null)

export const isMiniPay = () => Boolean(injected()?.isMiniPay)
export const web3AuthConfigured = () => Boolean(CLIENT_ID)

export function isMobileBrowser() {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  // iPadOS and "Request desktop site" iPhones report Macintosh; touch points give them away.
  const desktopModeIOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1
  return /Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i.test(ua) || desktopModeIOS
}

async function getWeb3Auth(): Promise<Web3AuthInstance> {
  if (isMiniPay()) throw new Error('Web3Auth is not used inside MiniPay.')
  if (!CLIENT_ID) throw new Error('Wallet sign-in is not set up on this site yet.')
  if (instance) return instance
  if (initPromise) return initPromise
  initPromise = (async () => {
    const { Web3Auth, WEB3AUTH_NETWORK, fromViemChain } = await import('@web3auth/modal')
    const mobile = isMobileBrowser()
    const w3a = new Web3Auth({
      clientId: CLIENT_ID,
      web3AuthNetwork: WEB3AUTH_NETWORK.SAPPHIRE_MAINNET,
      chains: [{ ...fromViemChain(celo), rpcTarget: RPC }, ...(mobile ? [fromViemChain(mainnet)] : [])],
      // Phones: connect on Ethereum, where MetaMask normally already is. Connecting on Celo
      // makes Web3Auth ask MetaMask to switch chains straight after it approves, a second trip
      // to the MetaMask app that phone Chrome blocks without a tap, so it hung on "Connecting…".
      // Every Jara approval switches to Celo itself, on the person's tap.
      defaultChainId: `0x${(mobile ? mainnet : celo).id.toString(16)}`,
      // How long a wallet sign-in lasts before Web3Auth asks for Google or an email code again. Unset,
      // the project's default (about a day) applies, so people claiming daily sign in again every day.
      // Opt-in: asking for more than the Web3Auth plan allows makes social login fail (error 1003), so
      // set NEXT_PUBLIC_WEB3AUTH_SESSION_DAYS, rebuild, try a Gmail sign-in, and unset it if that fails.
      ...(SESSION_TIME && { sessionTime: SESSION_TIME }),
      // Phone browsers block popups: log in by redirect and come back.
      ...(isMobileBrowser() && { uiConfig: { uxMode: 'redirect' as const } }),
    })
    const init = w3a.init()
    void init.then(() => (instance = w3a), () => {})
    await Promise.race([init, new Promise((_, reject) => setTimeout(() => reject(new Error('Wallet sign-in took too long. Try again.')), 15_000))])
    instance = w3a
    return w3a
  })()
  // A failed init must not block every later try.
  initPromise.catch(() => (initPromise = null))
  return initPromise
}

/** What a login that leaves the page was started for, so the screen that started it carries on. */
export type ResumeAction = 'connect' | 'self-claim' | 'approve'
const RESUME_ACTIONS: readonly ResumeAction[] = ['connect', 'self-claim', 'approve']

/** True when this page load is the return from a Web3Auth login redirect. */
export function isLoginRedirectReturn() {
  if (typeof window === 'undefined') return false
  const { hash, search } = window.location
  return /[#&?]b64Params=/.test(`?${search.slice(1)}&${hash.slice(1)}`) || /(^#|&)(sessionId|sessionNamespace|error)=/.test(hash)
}

/**
 * Back from a phone login, Web3Auth's answer is in the URL and is only read by init(). Start it as
 * soon as the page loads, on every screen, before any navigation can drop the URL hash: the claim
 * card, Claim Week and Automations never started it, so the login was lost and Claim came back.
 */
export function pickUpLoginRedirect() {
  if (typeof window === 'undefined' || isMiniPay() || !CLIENT_ID || !isLoginRedirectReturn()) return
  void getWeb3Auth().catch(() => {})
}
// Read once, as the page loads: init() then takes Web3Auth's answer out of the URL.
const returnedFromLogin = isLoginRedirectReturn()
pickUpLoginRedirect()

// How long to wait for a login that came back from a redirect to be restored.
const RESTORE_WAIT_MS = 25_000
let restored: Promise<EIP1193Provider | null> | null = null
let restoreFailure: string | null = null

/** Why the login from the last redirect wasn't restored (Web3Auth's own words, or a timeout), for the claim report. */
export function loginRestoreFailure(): string | null {
  return restoreFailure
}

/**
 * The wallet from a login redirect, once Web3Auth has really finished restoring it (null if it can't).
 * init() resolves before that: the SDK starts its login connector in the background and only then
 * reads the session in the URL, which takes a few seconds on a phone. Checking `connected` straight
 * after init() saw "not yet", so Jara said the sign-in was lost, and a second tap on Claim asked
 * Web3Auth for a new login (another email code) while the first was still being restored.
 */
function restoredLogin(w3a: Web3AuthInstance): Promise<EIP1193Provider | null> {
  if (!returnedFromLogin) return Promise.resolve(w3a.connected && w3a.provider ? (w3a.provider as EIP1193Provider) : null)
  restored ??= new Promise<EIP1193Provider | null>((resolve) => {
    let done = false
    const started = Date.now()
    const finish = (p: EIP1193Provider | null, why?: string) => {
      if (done) return
      done = true
      if (!p) restoreFailure = `${why ?? 'not restored'} after ${Math.round((Date.now() - started) / 1000)}s (status ${String(w3a.status)})`
      window.clearTimeout(timer)
      window.clearInterval(poll)
      w3a.removeListener?.('connected', check)
      w3a.removeListener?.('rehydration_error', fail)
      w3a.removeListener?.('errored', fail)
      resolve(p)
    }
    const check = () => { if (w3a.connected && w3a.provider) finish(w3a.provider as EIP1193Provider) }
    const fail = (err?: unknown) => {
      const e = err as { message?: unknown; code?: unknown } | undefined
      finish(null, e?.message ? `web3auth: ${String(e.message).slice(0, 80)}${e.code ? ` (${String(e.code)})` : ''}` : 'web3auth error')
    }
    const timer = window.setTimeout(() => finish(null, 'timed out'), RESTORE_WAIT_MS)
    // The 'connected' event can come before `provider` is set: look again every moment too.
    const poll = window.setInterval(check, 250)
    w3a.on?.('connected', check)
    w3a.on?.('rehydration_error', fail)
    w3a.on?.('errored', fail)
    check()
  })
  // Kept for the page's life: after a sign-out (wrong wallet) it must not hand back the old wallet.
  return restored.then((p) => (p && w3a.connected ? p : null))
}

function readResume(): { action: ResumeAction; at: number } | null {
  try {
    const raw = window.sessionStorage.getItem(RESUME_KEY)
    if (!raw) return null
    if (raw === '1') return { action: 'connect', at: Date.now() } // written before this change
    const parsed = JSON.parse(raw) as { action?: unknown; at?: unknown }
    const action = RESUME_ACTIONS.find((a) => a === parsed.action) ?? 'connect'
    const at = Number(parsed.at)
    return Number.isFinite(at) && Date.now() - at < RESUME_TTL_MS ? { action, at } : null
  } catch {
    return null
  }
}

function clearResume() {
  try {
    window.sessionStorage.removeItem(RESUME_KEY)
  } catch {
    /* private browsing */
  }
}

/** A login for `action` left the page and has not been picked up yet. */
export function resumePending(action: ResumeAction): boolean {
  if (typeof window === 'undefined') return false
  // A claim or approval only carries on when this page load really is the way back from a login,
  // never because a reload follows a sign-in window the person closed.
  if (action !== 'connect' && !returnedFromLogin) return false
  return readResume()?.action === action
}

/** Start loading the SDK on hover/press so the tap itself opens the modal quickly. */
export function prewarmWallet() {
  if (typeof window === 'undefined' || isMiniPay() || !CLIENT_ID) return
  void getWeb3Auth().catch(() => {})
}

/**
 * The wallet to use: MiniPay's own, an existing Web3Auth session, or the Web3Auth modal.
 * On phones, social login leaves the page and comes back; `resumeWallet` picks it up.
 */
export async function getWalletProvider(resumeAs: ResumeAction = 'connect'): Promise<EIP1193Provider> {
  const own = injected()
  if (own && isMiniPay()) return own
  if (!CLIENT_ID) {
    if (own) return own
    throw new Error('No wallet found. Open Jara in your wallet app’s browser.')
  }
  const w3a = await getWeb3Auth()
  if (w3a.connected && w3a.provider) return w3a.provider as EIP1193Provider
  // Just back from a login: use it once it is restored, rather than asking for a new one.
  const back = await restoredLogin(w3a)
  if (back) return back
  try {
    window.sessionStorage.setItem(RESUME_KEY, JSON.stringify({ action: resumeAs, at: Date.now() }))
  } catch {
    /* private browsing */
  }
  // Kept when connect fails: a phone redirect hides the modal and can look like a close a moment
  // before the page leaves, and clearing it then lost the login. It expires after RESUME_TTL_MS.
  const provider = await connectWithEscape(w3a)
  if (!provider) throw new Error('Wallet didn’t connect. Try again.')
  clearResume()
  return provider
}

let cancelPending: (() => void) | null = null

/** Stop waiting for a connect that is stuck (shown as a "Cancel" link while connecting). */
export function cancelConnect() {
  cancelPending?.()
}

/**
 * w3a.connect(), but it always settles. The SDK only rejects when the modal closes if it hears
 * the close on a one-shot listener that the modal's own "opened" event already used up, so a
 * closed modal (or MetaMask's app opening and hiding it) left the promise, and our button,
 * hanging on "Connecting…" forever. Here: connected → resolve; modal closed and nothing in
 * progress → reject; came back from a wallet app and still not connected after a while →
 * reject; or the person taps Cancel.
 */
function connectWithEscape(w3a: Web3AuthInstance): Promise<EIP1193Provider> {
  return new Promise<EIP1193Provider>((resolve, reject) => {
    let settled = false
    const timers: number[] = []
    const later = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms))
    const connected = () => (w3a.connected && w3a.provider ? (w3a.provider as EIP1193Provider) : null)
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      timers.forEach((t) => window.clearTimeout(t))
      w3a.removeListener?.('MODAL_VISIBILITY', onVisibility)
      w3a.removeListener?.('connected', onConnected)
      w3a.removeListener?.('errored', onError)
      document.removeEventListener('visibilitychange', onPageVisible)
      cancelPending = null
      fn()
    }
    const fail = (message: string) => finish(() => reject(new Error(message)))
    const onConnected = () => {
      const p = connected()
      if (p) finish(() => resolve(p))
    }
    const onError = (err: unknown) => finish(() => reject(err instanceof Error ? err : new Error('Wallet didn’t connect. Try again.')))
    const onVisibility = (visible: boolean) => {
      if (visible) return
      // Give a just-finished login a moment to report "connected".
      later(1200, () => {
        if (connected()) return onConnected()
        if (w3a.status === 'connecting') return // e.g. waiting in the MetaMask app
        fail('Wallet didn’t connect. Try again.')
      })
    }
    // Back from a wallet app (MetaMask on a phone): pick up a connection that finished there.
    const onPageVisible = () => {
      if (document.visibilityState !== 'visible') return
      later(1500, () => {
        if (connected()) onConnected()
      })
    }
    cancelPending = () => fail('Connection cancelled.')

    w3a.on?.('MODAL_VISIBILITY', onVisibility)
    w3a.on?.('connected', onConnected)
    w3a.on?.('errored', onError)
    document.addEventListener('visibilitychange', onPageVisible)

    w3a.connect().then(
      (p: EIP1193Provider | null) => (p ? finish(() => resolve(p)) : onConnected()),
      (err: unknown) => onError(err),
    )
  })
}

/**
 * After a phone login redirect: the restored wallet, if the person was mid-login for `action`.
 * A login started for another screen is left for that screen to pick up.
 */
export async function resumeWallet(action: ResumeAction = 'connect'): Promise<EIP1193Provider | null> {
  if (!resumePending(action)) return null
  clearResume()
  if (isMiniPay() || !CLIENT_ID) return null
  const w3a = await getWeb3Auth().catch(() => null)
  return w3a ? restoredLogin(w3a) : null
}

/** The already signed-in wallet, without ever opening the login modal. */
export async function connectedWallet(): Promise<EIP1193Provider | null> {
  const own = injected()
  if (own && isMiniPay()) return own
  if (!CLIENT_ID) return null
  const w3a = await getWeb3Auth().catch(() => null)
  return w3a ? restoredLogin(w3a) : null
}

/**
 * Why GoodDollar's face check won't run in this browser, or null. Mirrors
 * goodid.gooddollar.org: on iPhone only Safari works (Chrome and every in-app
 * browser are refused); on Android, in-app browsers and webviews are refused.
 */
export function faceCheckBrowserProblem(): string | null {
  if (typeof navigator === 'undefined') return null
  if (isMiniPay()) return null
  const ua = navigator.userAgent
  const inApp = /Telegram|Instagram|FBAN|FBAV|FB_IAB|Line\/|WhatsApp|Snapchat|TikTok|musical_ly|; wv\)/i.test(ua)
    || typeof (window as unknown as { TelegramWebviewProxy?: unknown }).TelegramWebviewProxy !== 'undefined'
  const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  if (iOS && (inApp || /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua) || !/Safari\//.test(ua)))
    return 'On iPhone the face check only works in Safari. Tap the share icon or ⋯ and choose “Open in Safari”, sign in the same way as before, then renew there.'
  if (inApp) return 'The face check can’t use your camera inside this app’s browser. Tap ⋮ and choose “Open in Chrome”, sign in the same way as before, then renew there.'
  return null
}

/** Sign out of Web3Auth so the next Connect can pick a different wallet or login. */
export async function switchWallet() {
  if (isMiniPay() || !CLIENT_ID) return
  const w3a = await getWeb3Auth().catch(() => null)
  if (w3a?.connected) await w3a.logout().catch(() => {})
}
