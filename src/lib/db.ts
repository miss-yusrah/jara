import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createClient, type Client, type InValue, type Transaction } from '@libsql/client'
import { serverConfig } from './env'

// SQLite locally (file:data/jara.db), Turso/libSQL in production.
// G$ amounts are stored as wei strings (18 decimals on Celo).
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS daily_challenge_attempts (
    contract TEXT NOT NULL, root TEXT NOT NULL, day INTEGER NOT NULL,
    answers TEXT NOT NULL, reviewed_at INTEGER, created_at INTEGER NOT NULL,
    PRIMARY KEY (contract, root, day)
  )`,
  `CREATE TABLE IF NOT EXISTS daily_challenge_draws (
    contract TEXT NOT NULL, day INTEGER NOT NULL, seed TEXT NOT NULL,
    participants TEXT NOT NULL, block_number TEXT NOT NULL, block_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL, PRIMARY KEY (contract, day)
  )`,
  `CREATE TABLE IF NOT EXISTS daily_challenge_winners (
    contract TEXT NOT NULL, day INTEGER NOT NULL, root TEXT NOT NULL, rank INTEGER NOT NULL,
    phone TEXT, network TEXT, recipient_at INTEGER, delivery_ref TEXT, delivered_at INTEGER,
    PRIMARY KEY (contract, day, root), UNIQUE (contract, day, rank)
  )`,
  `CREATE TABLE IF NOT EXISTS referral_budget (id TEXT PRIMARY KEY, amount_gd INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS exam_attempts (
    run_id INTEGER PRIMARY KEY REFERENCES ai_runs(id), user_id TEXT NOT NULL REFERENCES users(id),
    answers TEXT NOT NULL DEFAULT '[]', current_question INTEGER NOT NULL DEFAULT 0,
    submitted_at INTEGER, revision INTEGER NOT NULL DEFAULT 0
  )`,
  // One row per finished practice paper, kept across retakes, for the student's progress view.
  `CREATE TABLE IF NOT EXISTS exam_results (
    run_id INTEGER NOT NULL REFERENCES ai_runs(id), user_id TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL, score INTEGER NOT NULL, total INTEGER NOT NULL, topics TEXT NOT NULL DEFAULT '{}',
    submitted_at INTEGER NOT NULL, PRIMARY KEY (run_id, submitted_at)
  )`,
  // The study library: notes a student writes or saves from a Jara AI answer.
  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL,
    source TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS notes_user_idx ON notes (user_id, updated_at)',
  // One note per saved answer, so tapping "Save as note" twice does not make a copy.
  'CREATE UNIQUE INDEX IF NOT EXISTS notes_source_idx ON notes (user_id, source)',
  `CREATE TABLE IF NOT EXISTS wallet_bindings (root_address TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE)`,
  // Explicit operator grants for existing accounts sharing one verified wallet.
  // The original binding remains the default account for wallet sign-in.
  `CREATE TABLE IF NOT EXISTS wallet_sharing (
    user_id TEXT PRIMARY KEY REFERENCES users(id), root_address TEXT NOT NULL, created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS money_locks (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS chain_transactions (
    id TEXT PRIMARY KEY, sender TEXT NOT NULL, intent TEXT NOT NULL,
    raw TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending',
    fee_wei TEXT NOT NULL DEFAULT '0', created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS chain_sender_pending ON chain_transactions(sender) WHERE status = 'pending'`,
  `CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, jar TEXT NOT NULL, amount_wei TEXT NOT NULL,
    source TEXT NOT NULL, refund_address TEXT NOT NULL, fees_wei TEXT NOT NULL DEFAULT '0',
    status TEXT NOT NULL DEFAULT 'reserved', tx_hash TEXT, refund_hash TEXT, created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS money_requests (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    data TEXT, result TEXT, created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bill_notices (activity_id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT,
    session_token TEXT UNIQUE,
    tg_chat_id TEXT UNIQUE,
    link_code TEXT UNIQUE,
    root_address TEXT,
    agent_address TEXT NOT NULL UNIQUE,
    agent_key_enc TEXT NOT NULL,
    connected INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    last_claim_day TEXT,
    pending_action TEXT,
    created_at INTEGER NOT NULL
  )`,
  // Invite-milestone rewards: G$ sent automatically from the referral wallet to the person's own
  // wallet, once per milestone (10 friends = 1, 20 = 2…). 'manual' = paid before this existed.
  `CREATE TABLE IF NOT EXISTS referral_payouts (
    user_id TEXT NOT NULL REFERENCES users (id),
    milestone INTEGER NOT NULL,
    status TEXT NOT NULL,
    amount_ngn INTEGER NOT NULL,
    amount_g TEXT,
    to_address TEXT,
    tx_hash TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, milestone)
  )`,
  // One-time steps that must never run twice (by name).
  'CREATE TABLE IF NOT EXISTS app_flags (name TEXT PRIMARY KEY, at INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS jars (
    user_id TEXT NOT NULL REFERENCES users (id),
    kind TEXT NOT NULL,
    balance_wei TEXT NOT NULL DEFAULT '0',
    target_ngn INTEGER NOT NULL,
    auto_pay INTEGER NOT NULL DEFAULT 0,
    details TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (user_id, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users (id),
    type TEXT NOT NULL,
    jar TEXT,
    amount_wei TEXT,
    amount_ngn INTEGER,
    tx_hash TEXT,
    status TEXT NOT NULL DEFAULT 'done',
    title TEXT NOT NULL,
    detail TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS exam_results_user_idx ON exam_results (user_id, submitted_at)`,
  `CREATE INDEX IF NOT EXISTS activity_user_idx ON activity (user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users (id),
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS messages_user_idx ON messages (user_id, id)`,
  // USDC the operator has put into AntSeed, to track how much G$ has paid it back.
  `CREATE TABLE IF NOT EXISTS treasury_topups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    amount_usd REAL NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL
  )`,
  // Jara AI chat: conversations and their messages.
  `CREATE TABLE IF NOT EXISTS ai_chats (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    tool TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ai_chats_user_idx ON ai_chats (user_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS ai_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL REFERENCES ai_chats (id),
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    cost_gd INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ai_messages_chat_idx ON ai_messages (chat_id, id)`,
  // AI helper uses, paid in G$.
  `CREATE TABLE IF NOT EXISTS ai_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users (id),
    tool TEXT NOT NULL,
    input TEXT NOT NULL,
    output TEXT NOT NULL,
    cost_gd INTEGER NOT NULL,
    demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ai_runs_user_idx ON ai_runs (user_id, id)`,
  `CREATE TABLE IF NOT EXISTS telemetry_sent (
    id TEXT PRIMARY KEY,
    tx_hash TEXT NOT NULL,
    sent_at INTEGER NOT NULL
  )`,
  // One row per reward a user has received, keyed so each reward pays once per period.
  `CREATE TABLE IF NOT EXISTS rewards_paid (
    user_id TEXT NOT NULL REFERENCES users (id),
    reward_key TEXT NOT NULL,
    amount_gd INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, reward_key)
  )`,
  // Actions the AI assistant asked for that charge G$ or change payment settings. They run
  // only after the user approves this exact stored request (see lib/agent/approvals.ts).
  `CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    tool TEXT NOT NULL,
    args TEXT NOT NULL,
    summary TEXT NOT NULL,
    cost_gd INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    result TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS approvals_user_idx ON approvals (user_id, status)`,
  // Each time an owner revealed their Jara wallet key; a signature works once.
  `CREATE TABLE IF NOT EXISTS key_exports (signature TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users (id), created_at INTEGER NOT NULL)`,
  // One referral reward per verified GoodDollar identity, ever: the identity (root wallet),
  // not the Jara account, is what makes a referred person unique.
  `CREATE TABLE IF NOT EXISTS referral_identities (
    root_address TEXT PRIMARY KEY,
    referrer_id TEXT NOT NULL REFERENCES users (id),
    referred_user_id TEXT NOT NULL REFERENCES users (id),
    created_at INTEGER NOT NULL
  )`,
  // Jara Streak (campus bounty). One player per verified identity (root wallet) per event.
  `CREATE TABLE IF NOT EXISTS streak_players (
    event_id TEXT NOT NULL,
    root_address TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    campus TEXT,
    best_score INTEGER NOT NULL DEFAULT 0,
    best_streak INTEGER NOT NULL DEFAULT 0,
    best_at INTEGER,
    runs INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (event_id, root_address)
  )`,
  `CREATE INDEX IF NOT EXISTS streak_players_board_idx ON streak_players (event_id, best_score DESC, best_at)`,
  `CREATE TABLE IF NOT EXISTS streak_runs (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    root_address TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    day TEXT NOT NULL,
    question_ids TEXT NOT NULL,
    current INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    score INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    ended TEXT,
    earned_gd INTEGER NOT NULL DEFAULT 0,
    paid_at INTEGER,
    tx_hash TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS streak_runs_player_idx ON streak_runs (event_id, root_address, day)`,
  `CREATE TABLE IF NOT EXISTS streak_answers (
    run_id TEXT NOT NULL REFERENCES streak_runs (id),
    idx INTEGER NOT NULL,
    question_id TEXT NOT NULL,
    flipped INTEGER NOT NULL,
    issued_at INTEGER NOT NULL,
    deadline INTEGER NOT NULL,
    answered_at INTEGER,
    choice INTEGER,
    correct INTEGER,
    points INTEGER NOT NULL DEFAULT 0,
    gd INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (run_id, idx)
  )`,
  // Jara credit: G$ held by Jara for someone, spendable only inside Jara (airtime, data,
  // electricity, Jara AI), never withdrawable. One row per movement; the balance is the sum.
  // Ids are operation ids, so a retried grant, spend or refund is recorded once.
  `CREATE TABLE IF NOT EXISTS credit_entries (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    amount_wei TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS credit_entries_user_idx ON credit_entries (user_id)`,
  // Exam Week (removed Dec 2026): study squads and scores. Kept so past records stay readable.
  `CREATE TABLE IF NOT EXISTS exam_squads (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users (id),
    created_at INTEGER NOT NULL,
    UNIQUE (event_id, code)
  )`,
  `CREATE TABLE IF NOT EXISTS exam_squad_members (
    event_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    squad_id TEXT NOT NULL REFERENCES exam_squads (id),
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (event_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS exam_squad_members_squad_idx ON exam_squad_members (squad_id)`,
  `CREATE TABLE IF NOT EXISTS exam_week_scores (
    run_id INTEGER PRIMARY KEY,
    event_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    score INTEGER NOT NULL,
    questions INTEGER NOT NULL,
    points INTEGER NOT NULL,
    day TEXT NOT NULL,
    cashback_gd INTEGER NOT NULL DEFAULT 0,
    submitted_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS exam_week_scores_user_idx ON exam_week_scores (event_id, user_id)`,
  // First self-claim reminders on Telegram (self-claim-nudges.ts): at most two per person, ever.
  `CREATE TABLE IF NOT EXISTS self_claim_nudges (
    user_id TEXT NOT NULL REFERENCES users (id),
    kind TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind)
  )`,
  // Exam Week Telegram reminders already sent (removed Dec 2026).
  `CREATE TABLE IF NOT EXISTS exam_week_nudges (
    event_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    kind TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (event_id, user_id, kind)
  )`,
  // Winners, frozen once when the bounty closes, so a re-run pays the same people the same amount.
  `CREATE TABLE IF NOT EXISTS streak_prizes (
    event_id TEXT NOT NULL,
    rank INTEGER NOT NULL,
    root_address TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    score INTEGER NOT NULL,
    amount_gd INTEGER NOT NULL,
    tx_hash TEXT,
    paid_at INTEGER,
    PRIMARY KEY (event_id, rank)
  )`,
  // Simulated balances for CHAIN_MODE=mock.
  `CREATE TABLE IF NOT EXISTS mock_balances (address TEXT PRIMARY KEY, wei TEXT NOT NULL)`,
  // Proactive jobs the user switched on: daily exam drills, opportunity scout, verification reminders.
  `CREATE TABLE IF NOT EXISTS agent_jobs (
    user_id TEXT PRIMARY KEY REFERENCES users (id),
    exam_on INTEGER NOT NULL DEFAULT 0,
    exam TEXT,
    exam_subjects TEXT NOT NULL DEFAULT '[]',
    exam_date TEXT,
    exam_last_day TEXT,
    exam_count INTEGER NOT NULL DEFAULT 0,
    scout_on INTEGER NOT NULL DEFAULT 0,
    scout_interests TEXT,
    scout_last_at INTEGER,
    verify_warned_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS scout_seen (
    user_id TEXT NOT NULL REFERENCES users (id),
    link TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, link)
  )`,
  // CELO Jara sent to a user's own wallet so they could claim from it: at most one per claim period.
  `CREATE TABLE IF NOT EXISTS gas_drips (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    address TEXT NOT NULL,
    amount_wei TEXT NOT NULL,
    tx_hash TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS gas_drips_time_idx ON gas_drips (created_at)`,
  // Partner airtime (src/lib/partner-airtime.ts): one row per quote; tx_hash can pay one order only.
  `CREATE TABLE IF NOT EXISTS partner_orders (
    id TEXT PRIMARY KEY,
    partner TEXT NOT NULL,
    kind TEXT NOT NULL,
    network TEXT NOT NULL,
    phone TEXT NOT NULL,
    amount_ngn INTEGER NOT NULL,
    quote_wei TEXT NOT NULL,
    payer TEXT NOT NULL,
    treasury TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    tx_hash TEXT UNIQUE,
    provider TEXT,
    reference TEXT,
    outcome TEXT,
    refund_hash TEXT,
    message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS partner_orders_status_idx ON partner_orders (status, created_at)`,
]

const globalForDb = globalThis as typeof globalThis & { __jaraDb?: Promise<Client> }

export function db(): Promise<Client> {
  globalForDb.__jaraDb ??= connect().catch((err: unknown) => {
    globalForDb.__jaraDb = undefined
    throw err
  })
  return globalForDb.__jaraDb
}

async function connect(): Promise<Client> {
  const { url, authToken } = serverConfig().db
  if (url.startsWith('file:')) mkdirSync(path.dirname(url.slice('file:'.length)), { recursive: true })
  const client = createClient({ url, authToken })
  await client.batch(SCHEMA, 'write')
  // Columns added after the first release.
  for (const sql of [
    'ALTER TABLE users ADD COLUMN claimer_address TEXT',
    // Jara Streak per-answer G$ (added after the first test build of the bounty).
    'ALTER TABLE streak_runs ADD COLUMN earned_gd INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE streak_runs ADD COLUMN paid_at INTEGER',
    'ALTER TABLE streak_runs ADD COLUMN tx_hash TEXT',
    'ALTER TABLE streak_answers ADD COLUMN gd INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN claimer_factory TEXT',
    'ALTER TABLE users ADD COLUMN claimer_active INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN skills TEXT NOT NULL DEFAULT \'[]\'',
    'ALTER TABLE users ADD COLUMN city TEXT',
    'ALTER TABLE users ADD COLUMN referred_by TEXT',
    'ALTER TABLE users ADD COLUMN last_run_at INTEGER',
    // Public referral code, kept separate from link_code (which signs people in).
    'ALTER TABLE users ADD COLUMN ref_code TEXT',
    'CREATE UNIQUE INDEX IF NOT EXISTS users_ref_code_idx ON users (ref_code)',
    'ALTER TABLE jars ADD COLUMN every_days INTEGER',
    'ALTER TABLE jars ADD COLUMN last_paid_at INTEGER',
    // Bill payments still processing at the provider, so they can be settled later.
    'ALTER TABLE activity ADD COLUMN provider TEXT',
    'ALTER TABLE activity ADD COLUMN provider_ref TEXT',
    // Network fees Jara paid in CELO for this person, owed back in G$ (wei).
    "ALTER TABLE users ADD COLUMN gas_owed_wei TEXT NOT NULL DEFAULT '0'",
    'CREATE INDEX IF NOT EXISTS activity_provider_ref_idx ON activity (provider_ref)',
    'ALTER TABLE activity ADD COLUMN operation_id TEXT',
    // Jara credit covering part of a purchase (the rest is charged from the wallet).
    "ALTER TABLE payments ADD COLUMN credit_wei TEXT NOT NULL DEFAULT '0'",
    // Credit pools (credit.ts): 'any', or 'airtime' (the airtime campaign, airtime and data only).
    "ALTER TABLE credit_entries ADD COLUMN pool TEXT NOT NULL DEFAULT 'any'",
    // The part of credit_wei that came from the 'airtime' pool, so a refund goes back to the right pool.
    "ALTER TABLE payments ADD COLUMN airtime_credit_wei TEXT NOT NULL DEFAULT '0'",
    'CREATE UNIQUE INDEX IF NOT EXISTS activity_operation_idx ON activity(operation_id)',
    'CREATE INDEX IF NOT EXISTS streak_runs_open_idx ON streak_runs (event_id, finished_at, paid_at)',
    // Accounts opened by a purchase through a partner app (e.g. 'goodbuild'), not a Jara sign-up.
    'ALTER TABLE users ADD COLUMN joined_via TEXT',
    // The Jara account a delivered partner order was recorded on ('' = buyer not GoodDollar-verified).
    'ALTER TABLE partner_orders ADD COLUMN account_id TEXT',
    // The language the student wants Jara's helpers to use: 'en' (default) or 'pcm' (Nigerian Pidgin).
    'ALTER TABLE users ADD COLUMN language TEXT',
    // When the person last opened Jara (web or Telegram): automatic claims pause after a week away.
    'ALTER TABLE users ADD COLUMN last_seen_at INTEGER',
    // G$ from daily claims not yet shared into jars: only this part is split with the AI jar (jars.ts syncJars).
    "ALTER TABLE users ADD COLUMN claim_unsplit_wei TEXT NOT NULL DEFAULT '0'",
    // "Your face check has expired" messages sent since it expired (agent/jobs.ts).
    'ALTER TABLE agent_jobs ADD COLUMN verify_expired_sent INTEGER NOT NULL DEFAULT 0',
  ]) {
    try {
      await client.execute(sql)
    } catch {
      /* column already exists */
    }
  }
  // Accounts from before last_seen_at was kept start from now, so nobody's claims pause on the day this ships.
  await client.execute({ sql: 'UPDATE users SET last_seen_at = ? WHERE last_seen_at IS NULL', args: [Date.now()] })
  await leaveDemoMode(client)
  await referralStartingLine(client)
  await renewRecurringConsent(client)
  // Referral rewards paid before identities were tracked (keyed "referral-<account id>")
  // count against that account's identity, so the same person is never paid for twice.
  await client.execute(`INSERT OR IGNORE INTO referral_identities (root_address, referrer_id, referred_user_id, created_at)
    SELECT lower(u.root_address), r.user_id, u.id, MIN(r.created_at)
    FROM rewards_paid r JOIN users u ON u.id = substr(r.reward_key, 10)
    WHERE r.reward_key GLOB 'referral-u_*' AND u.root_address IS NOT NULL
    GROUP BY lower(u.root_address)`)
  // Count historical confirmed and uncertain payouts against the same lifetime budget.
  await client.execute(`INSERT OR IGNORE INTO referral_budget(id, amount_gd, created_at)
    SELECT 'reward:' || user_id || ':' || reward_key, amount_gd, created_at FROM rewards_paid WHERE reward_key GLOB 'referral-*'`)
  await client.execute(`INSERT OR IGNORE INTO referral_budget(id, amount_gd, created_at)
    SELECT id, CAST(json_extract(intent, '$.transfer.amount') AS REAL) / 1e18, created_at FROM chain_transactions
    WHERE id GLOB 'reward:*:referral-*' AND json_extract(intent, '$.transfer.amount') IS NOT NULL`)
  return client
}

/** A database is permanently assigned to one money mode. Never erase journals on a mode switch. */
async function leaveDemoMode(client: Client) {
  await client.execute('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const mode = serverConfig().chain.mode
  const previous = (await client.execute("SELECT value FROM meta WHERE key = 'chain_mode'")).rows[0]
  if (!previous && Number((await client.execute('SELECT COUNT(*) AS n FROM users')).rows[0].n) > 0) { client.close(); throw new Error('Existing database has no money-mode marker. Verify its provenance before assigning a mode.') }
  await client.execute({ sql: "INSERT OR IGNORE INTO meta (key, value) VALUES ('chain_mode', ?)", args: [mode] })
  const stored = (await client.execute("SELECT value FROM meta WHERE key = 'chain_mode'")).rows[0]?.value
  if (stored !== mode) { client.close(); throw new Error('Database money mode does not match CHAIN_MODE. Use a separate database; existing funds and journals are unchanged.') }
}

/** Old recurring settings had no enforceable consent. Pause once, retaining settings and recovery journals. */
async function renewRecurringConsent(client: Client) {
  const tx = await client.transaction('write')
  try {
    const claimed = await tx.execute("INSERT OR IGNORE INTO meta(key, value) VALUES ('consent_reset_v1', 'done')")
    if (claimed.rowsAffected) {
      await tx.execute(`INSERT INTO messages(user_id, role, content, created_at)
        SELECT id, 'assistant', 'For your safety, existing automatic bill payments and paid scheduled jobs have been paused. Review your settings and explicitly enable them again. Payments already submitted will still be reconciled.', ${Date.now()}
        FROM users WHERE EXISTS (SELECT 1 FROM jars WHERE user_id = users.id AND auto_pay = 1)
        OR EXISTS (SELECT 1 FROM agent_jobs WHERE user_id = users.id AND (exam_on = 1 OR scout_on = 1))`)
      await tx.execute('UPDATE jars SET auto_pay = 0')
      await tx.execute('UPDATE agent_jobs SET exam_on = 0, scout_on = 0')
      // Revoke sessions and login links potentially exposed in group chats.
      await tx.execute("UPDATE users SET tg_chat_id = NULL, session_token = lower(hex(randomblob(24))), link_code = lower(hex(randomblob(12))) WHERE tg_chat_id IS NOT NULL AND (tg_chat_id GLOB '*[^0-9]*' OR tg_chat_id NOT GLOB '[1-9]*')")
    }
    await tx.commit()
  } catch (err) { await tx.rollback(); throw err } finally { tx.close() }
}

export async function run(sql: string, args: InValue[] = []) {
  if (moneyLockContext.getStore()?.size && !/^\s*SELECT\b/i.test(sql)) {
    return atomic((tx) => tx.execute({ sql, args }))
  }
  return executeStatement(sql, args)
}

// Retry only SQLite's explicit contention error, and only at boundaries that
// have not committed work. Yield so another request can release its lock;
// a synchronous SQLite busy timeout would block that request's event loop.
async function retryDatabaseBusy<T>(fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 1_000
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'SQLITE_BUSY' || Date.now() >= deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, Math.min(20 * 2 ** Math.min(attempt, 3), 100, deadline - Date.now())))
    }
  }
}

// Standalone statements only. Money-lock bookkeeping uses this directly so
// acquiring/releasing a lease does not itself require holding that lease.
export async function executeStatement(sql: string, args: InValue[] = []) {
  const shared = await db()
  return retryDatabaseBusy(async () => {
    const client = operationClient(shared)
    try {
      return await client.execute({ sql, args })
    } finally {
      if (client !== shared) client.close()
    }
  })
}

// The local driver can leave a failed statement active after SQLITE_BUSY.
// Keep each local operation's connection private and close it on completion,
// including failed BEGIN attempts. Remote clients keep their normal pooling.
function operationClient(shared: Client): Client {
  const config = serverConfig().db
  return config.url.startsWith('file:') ? createClient(config) : shared
}

// Every ledger write checks lease ownership inside the same database transaction.
// A worker that resumes after losing its lease cannot mutate the ledger.
export const moneyLockContext = new AsyncLocalStorage<Map<string, string>>()

export async function atomic<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
  const shared = await db()
  const { client, tx } = await retryDatabaseBusy(async () => {
    const client = operationClient(shared)
    try {
      return { client, tx: await client.transaction('write') }
    } catch (error) {
      if (client !== shared) client.close()
      throw error
    }
  })
  try {
    for (const [id, owner] of moneyLockContext.getStore() ?? []) {
      const lock = await tx.execute({ sql: 'SELECT 1 FROM money_locks WHERE id = ? AND owner = ? AND expires_at > ?', args: [id, owner, Date.now()] })
      if (!lock.rows.length) throw new Error('This operation lost its lock. Retry the same request.')
    }
    const result = await fn(tx)
    await tx.commit()
    return result
  } catch (err) {
    await tx.rollback()
    throw err
  } finally {
    tx.close()
    if (client !== shared) client.close()
  }
}

/**
 * Invite rewards were paid by hand (bank transfer) before Jara paid them through GoodCash. The first
 * time this runs, every full set of friends a person already has counts as paid, so nobody is paid
 * twice. From then on, each new set (10 by default) earns a reward. Runs once, ever.
 */
export async function referralStartingLine(client: Client, flag = 'referral_milestone_baseline') {
  if ((await client.execute({ sql: 'SELECT 1 FROM app_flags WHERE name = ?', args: [flag] })).rows.length) return 0
  const per = Math.max(1, Math.floor(serverConfig().referralMilestone.friends))
  const counts = (await client.execute('SELECT referrer_id, COUNT(*) AS n FROM referral_identities GROUP BY referrer_id')).rows
  const now = Date.now()
  const writes: { sql: string; args: (string | number)[] }[] = []
  for (const c of counts) {
    for (let m = 1; m <= Math.floor(Number(c.n) / per); m++) {
      writes.push({ sql: `INSERT OR IGNORE INTO referral_payouts (user_id, milestone, status, amount_ngn, error, created_at, updated_at)
        VALUES (?, ?, 'manual', 0, 'Paid before invite rewards moved into Jara', ?, ?)`, args: [String(c.referrer_id), m, now, now] })
    }
  }
  writes.push({ sql: 'INSERT OR IGNORE INTO app_flags (name, at) VALUES (?, ?)', args: [flag, now] })
  await client.batch(writes, 'write')
  return writes.length - 1
}
