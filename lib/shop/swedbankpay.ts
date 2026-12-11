import { randomUUID } from 'crypto'
import { createServiceClient } from '@/lib/supabase/server'
import { decryptSecret } from '@/lib/secrets'

// Swedbank Pay — Online Payments / Checkout v3.1, redirect-integration.
// Dokumentation: developer.swedbankpay.com/checkout-v3/ (payment-request, validate-status, post-purchase, callback)
//
//   1. POST /psp/paymentorders            → operation rel "redirect-checkout" (kunden sendes dertil)
//   2. Kunden kommer tilbage til completeUrl (siger IKKE at betalingen lykkedes) → GET paymentorder?$expand=paid
//   3. status "Paid" + paid.transactionType "Authorization" = beløbet er reserveret (kort, MobilePay)
//      "Sale" = trukket med det samme
//   4. Capture (POST …/captures) når varen sendes/udleveres — dansk regel: først trække ved levering
//      Cancel  (POST …/cancellations) hvis ordren annulleres før capture
//   Callback (POST til callbackUrl) er en sikkerhedsnet: vi henter altid status med GET selv.
//   Reversal (POST …/reversals) refunderer et trukket beløb — helt eller delvist, flere gange. Fuld refusion → status Reversed.
//   orderItems (varelinjer) sendes ved oprettelse, capture og reversal, så Merchant Portal viser linjerne. Summen skal give
//   præcis transaktionens beløb — ellers sendes ingen linjer (toOrderItems() returnerer null), så et køb aldrig blokeres.
//   Abort (PATCH paymentorder, operation "Abort") lukker en ubetalt betaling, før en ny oprettes til samme ordre —
//   ellers kan kunden stadig betale den gamle (anden fane, MobilePay-appen), og den kender vi ikke længere.
//
//   Headere (fundamental-principles): version=3.1, ny Session-Id pr. kald (sporing hos Swedbank), Forwarded med
//   kundens IP når den kendes (svindelvurdering). Kun basis-URL'erne gemmes — alle andre URL'er tages fra svarene.
//
// Opsætning: Indstillinger → Betaling (/admin/betaling, kun ejere) — gemmes krypteret i app_settings
// ('swedbankpay'). Fallback: env SWEDBANK_PAY_TOKEN, SWEDBANK_PAY_PAYEE_ID, SWEDBANK_PAY_ENV=test|prod.

export const SWEDBANK_SETTING = 'swedbankpay'
export type SwedbankEnv = 'test' | 'prod'
// openTest: testmiljøet er åbent for alle besøgende (bag kodeordet før lancering) — til Swedbanks accepttest
export type SwedbankConfig = { token: string; payeeId: string; env: SwedbankEnv; payeeName?: string; openTest?: boolean }

const BASE: Record<SwedbankEnv, string> = {
  test: 'https://api.externalintegration.payex.com',
  prod: 'https://api.payex.com',
}

type ResolvedConfig = { config: SwedbankConfig | null; source: 'shop' | 'env' | null; hint: string | null; updated_at: string | null; updated_by: string | null; unreadable: boolean; previewBlocked?: boolean }

// Vercel-previews bruger samme database og dermed de samme gemte nøgler. Når de er produktionsnøgler, ville en preview
// tage rigtige betalinger — derfor er produktionsnøgler slået fra på previews. Testnøgler virker (gemt eller fra env
// SWEDBANK_PAY_* med SWEDBANK_PAY_ENV=test, som kan sættes kun for Preview i Vercel).
export function blockOnPreview(r: ResolvedConfig, vercelEnv = process.env.VERCEL_ENV, envFallback = envConfig()): ResolvedConfig {
  if (vercelEnv !== 'preview' || r.config?.env !== 'prod') return r
  if (envFallback?.env === 'test') return { ...r, config: envFallback, source: 'env', hint: envFallback.token.slice(-4), previewBlocked: true }
  return { ...r, config: null, source: null, previewBlocked: true }
}

function envConfig(): SwedbankConfig | null {
  const token = process.env.SWEDBANK_PAY_TOKEN?.trim(), payeeId = process.env.SWEDBANK_PAY_PAYEE_ID?.trim()
  return token && payeeId ? { token, payeeId, env: process.env.SWEDBANK_PAY_ENV === 'prod' ? 'prod' : 'test' } : null
}

export async function resolveSwedbankConfig(): Promise<ResolvedConfig> {
  return blockOnPreview(await readSwedbankConfig())
}

async function readSwedbankConfig(): Promise<ResolvedConfig> {
  const { data: row, error } = await createServiceClient().from('app_settings')
    .select('value, hint, updated_at, updated_by').eq('key', SWEDBANK_SETTING).maybeSingle()
  const plain = !error && row ? decryptSecret(row.value) : null
  if (row && plain) {
    try {
      const c = JSON.parse(plain) as SwedbankConfig
      if (c.token && c.payeeId) return { config: { ...c, env: c.env === 'prod' ? 'prod' : 'test' }, source: 'shop', hint: row.hint, updated_at: row.updated_at, updated_by: row.updated_by, unreadable: false }
    } catch { /* falder igennem */ }
  }
  const config = envConfig()
  return { config, source: config ? 'env' : null, hint: config ? config.token.slice(-4) : null, updated_at: row?.updated_at ?? null, updated_by: row?.updated_by ?? null, unreadable: !!row && !plain }
}

export class SwedbankError extends Error {
  status: number
  body: unknown
  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

async function call<T>(cfg: SwedbankConfig, method: 'GET' | 'POST' | 'PATCH', pathOrUrl: string, body?: unknown, opts: { payerIp?: string } = {}): Promise<T> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${BASE[cfg.env]}${pathOrUrl}`
  const ip = opts.payerIp?.trim()
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      ...(method === 'GET' ? { Accept: 'application/json;version=3.1' } : { 'Content-Type': 'application/json;version=3.1', Accept: 'application/json;version=3.1' }),
      'User-Agent': 'LoveSailing/1.0',
      'Session-Id': randomUUID(),
      ...(ip && /^[0-9a-f.:]{3,45}$/i.test(ip) ? { Forwarded: `for=${ip.includes(':') ? `"[${ip}]"` : ip}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
    cache: 'no-store',
  })
  const json = await res.json().catch(() => null) as Record<string, unknown> | null
  if (!res.ok) {
    // Swedbank svarer med "problem"-JSON: { title, detail, problems: [{ name, description }] }
    const detail = (json?.detail as string) || (json?.title as string) || `HTTP ${res.status}`
    const problems = Array.isArray(json?.problems) ? (json!.problems as { name?: string; description?: string }[]).map(p => `${p.name}: ${p.description}`).join('; ') : ''
    throw new SwedbankError(`Swedbank Pay: ${detail}${problems ? ` (${problems})` : ''}`, res.status, json)
  }
  return json as T
}

type Operation = { rel: string; href: string; method: string }
export type PaidDetails = { maskedPan?: string; cardBrand?: string; expiryDate?: string; bin?: string }
export type PaymentOrderResponse = {
  paymentOrder: {
    id: string; status: 'Initialized' | 'Paid' | 'Failed' | 'Cancelled' | 'Aborted' | string
    amount: number; vatAmount: number
    remainingCaptureAmount?: number; remainingCancellationAmount?: number; remainingReversalAmount?: number
    paid?: { id: string; instrument?: string; transactionType?: 'Authorization' | 'Sale' | string; amount?: number; details?: PaidDetails }
  }
  operations: Operation[]
}

export const toMinor = (kr: number) => Math.round(kr * 100)
export const vatOf   = (minor: number) => Math.round(minor / 5)          // 25 % moms inkluderet i beløbet → moms = beløb/5

// ── Varelinjer (orderItems) ──────────────────────────────────────────────────────
export type SwedbankOrderItem = {
  reference: string; name: string; type: 'PRODUCT' | 'SHIPPING_FEE'; class: string
  quantity: number; quantityUnit: string; unitPrice: number; vatPercent: number; amount: number; vatAmount: number
}
export type OrderItems = { items: SwedbankOrderItem[]; vatAmount: number }
export type ItemSource = { reference: string; name: string; qty: number; unitPriceKr: number; amountKr: number; type?: 'PRODUCT' | 'SHIPPING_FEE' }

// Varer (og fragt) → Swedbanks varelinjer. Beløb i øre inkl. 25 % moms. null hvis summen ikke rammer beløbet præcist.
export function toOrderItems(src: ItemSource[], expectedMinor: number): OrderItems | null {
  const items: SwedbankOrderItem[] = src.filter(s => s.qty > 0 && s.amountKr > 0).map(s => {
    const amount = toMinor(s.amountKr)
    const unit   = toMinor(s.unitPriceKr)
    const exact  = Number.isInteger(s.qty) && unit * s.qty === amount     // ellers: 1 linje med hele beløbet
    const type   = s.type ?? 'PRODUCT'
    return {
      reference: s.reference.replace(/\s+/g, '').slice(0, 50) || (type === 'SHIPPING_FEE' ? 'FRAGT' : 'VARE'),
      name: (s.name || 'Vare').slice(0, 100), type, class: type === 'SHIPPING_FEE' ? 'Fragt' : 'Varer',
      quantity: exact ? s.qty : 1, quantityUnit: 'pcs', unitPrice: exact ? unit : amount,
      vatPercent: 2500, amount, vatAmount: vatOf(amount),
    }
  })
  if (!items.length || items.reduce((n, i) => n + i.amount, 0) !== expectedMinor) return null
  return { items, vatAmount: items.reduce((n, i) => n + i.vatAmount, 0) }
}

// Unik reference pr. handling (Swedbank: A-Za-z0-9, højst 30 tegn — bruges til "exactly-once")
export function payeeReference(orderNumber: string, kind: 'P' | 'C' | 'X' | 'R'): string {
  const base = orderNumber.replace(/[^A-Za-z0-9]/g, '').slice(0, 14)
  return `${base}${kind}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 30)
}

export async function createPaymentOrder(cfg: SwedbankConfig, o: {
  orderNumber: string; total: number; userAgent: string; site: string; payerIp?: string
  completeUrl: string; cancelUrl: string; callbackUrl: string; termsUrl: string
  orderItems?: OrderItems | null
}): Promise<{ id: string; redirectUrl: string; payeeReference: string }> {
  const amount = toMinor(o.total)
  const items  = o.orderItems && o.orderItems.items.reduce((n, i) => n + i.amount, 0) === amount ? o.orderItems : null
  const ref = payeeReference(o.orderNumber, 'P')
  const r = await call<PaymentOrderResponse>(cfg, 'POST', '/psp/paymentorders', {
    paymentOrder: {
      operation:   'Purchase',
      currency:    'DKK',
      amount,
      vatAmount:   items ? items.vatAmount : vatOf(amount),
      description: `Ordre ${o.orderNumber} — LoveSailing`.slice(0, 40),
      userAgent:   o.userAgent || 'Mozilla/5.0',
      language:    'da-DK',
      urls: {
        hostUrls:          [o.site],
        completeUrl:       o.completeUrl,
        cancelUrl:         o.cancelUrl,
        callbackUrl:       o.callbackUrl,
        termsOfServiceUrl: o.termsUrl,
      },
      payeeInfo: {
        payeeId:        cfg.payeeId,
        payeeReference: ref,
        payeeName:      cfg.payeeName || 'LoveSailing',
        orderReference: o.orderNumber,
      },
      ...(items ? { orderItems: items.items } : {}),
    },
  }, { payerIp: o.payerIp })
  const redirect = r.operations?.find(op => op.rel === 'redirect-checkout')?.href
  if (!redirect) throw new SwedbankError('Swedbank Pay returnerede ingen betalingsside (redirect-checkout)', 502, r)
  return { id: r.paymentOrder.id, redirectUrl: redirect, payeeReference: ref }
}

export function getPaymentOrder(cfg: SwedbankConfig, id: string) {
  return call<PaymentOrderResponse>(cfg, 'GET', `${id}?$expand=paid`)
}

function operation(po: PaymentOrderResponse, rel: string): string | null {
  return po.operations?.find(op => op.rel === rel)?.href ?? null
}

// Træk det reserverede beløb (hele eller en del). Kræver operationen "capture" på betalingen.
export async function capturePayment(cfg: SwedbankConfig, id: string, orderNumber: string, amountKr?: number, orderItems?: OrderItems | null) {
  const po = await getPaymentOrder(cfg, id)
  const href = operation(po, 'capture')
  if (!href) throw new SwedbankError('Betalingen kan ikke trækkes (ingen capture-operation — allerede trukket, annulleret eller ikke betalt)', 409, po)
  const amount = amountKr != null ? toMinor(amountKr) : (po.paymentOrder.remainingCaptureAmount ?? po.paymentOrder.amount)
  const items  = orderItems && orderItems.items.reduce((n, i) => n + i.amount, 0) === amount ? orderItems : null
  return call<unknown>(cfg, 'POST', href, {
    transaction: {
      description: `Levering af ordre ${orderNumber}`.slice(0, 40), amount, vatAmount: items ? items.vatAmount : vatOf(amount),
      payeeReference: payeeReference(orderNumber, 'C'), ...(items ? { orderItems: items.items } : {}),
    },
  })
}

// Refundér (hele eller en del af) et trukket beløb. Returnerer betalingen efter refusionen.
export async function reversePayment(cfg: SwedbankConfig, id: string, orderNumber: string, amountMinor: number, reason: string, orderItems?: OrderItems | null) {
  const po = await getPaymentOrder(cfg, id)
  const href = operation(po, 'reversal')
  if (!href) throw new SwedbankError('Betalingen kan ikke refunderes (ingen reversal-operation — ikke trukket endnu, eller allerede refunderet)', 409, po)
  const left = po.paymentOrder.remainingReversalAmount
  if (left != null && amountMinor > left) throw new SwedbankError(`Der kan højst refunderes ${(left / 100).toLocaleString('da-DK', { minimumFractionDigits: 2 })} kr på denne betaling`, 409, po)
  const items = orderItems && orderItems.items.reduce((n, i) => n + i.amount, 0) === amountMinor ? orderItems : null
  await call<unknown>(cfg, 'POST', href, {
    transaction: {
      description: (reason || `Refusion af ordre ${orderNumber}`).slice(0, 40), amount: amountMinor,
      vatAmount: items ? items.vatAmount : vatOf(amountMinor), payeeReference: payeeReference(orderNumber, 'R'),
      ...(items ? { orderItems: items.items } : {}),
    },
  })
  return getPaymentOrder(cfg, id)
}

// Frigiv reservationen (ordre annulleret før capture)
export async function cancelPayment(cfg: SwedbankConfig, id: string, orderNumber: string) {
  const po = await getPaymentOrder(cfg, id)
  const href = operation(po, 'cancel')
  if (!href) throw new SwedbankError('Betalingen kan ikke annulleres (ingen cancel-operation — allerede trukket eller ikke reserveret)', 409, po)
  return call<unknown>(cfg, 'POST', href, {
    transaction: { description: `Ordre ${orderNumber} annulleret`.slice(0, 40), payeeReference: payeeReference(orderNumber, 'X') },
  })
}

// Luk en betaling, der ikke er betalt endnu (status Initialized), så den ikke kan gennemføres senere.
// Returnerer betalingens status bagefter — 'Paid' betyder, at kunden nåede at betale, og den må IKKE erstattes.
export async function abortPaymentOrder(cfg: SwedbankConfig, id: string): Promise<string> {
  const po = await getPaymentOrder(cfg, id)
  const href = operation(po, 'abort')
  if (po.paymentOrder.status !== 'Initialized' || !href) return po.paymentOrder.status
  try {
    const r = await call<PaymentOrderResponse>(cfg, 'PATCH', href, { paymentOrder: { operation: 'Abort', abortReason: 'CancelledByConsumer' } })
    return r.paymentOrder?.status ?? 'Aborted'
  } catch (e) {
    // Fx betalt i samme øjeblik — hent den aktuelle status, så kaldet kan tage stilling
    const now = await getPaymentOrder(cfg, id).catch(() => null)
    if (now) return now.paymentOrder.status
    throw e
  }
}

// Tjek at token og Payee ID virker (opretter intet). Et GET på en ukendt betaling giver 404 ved gyldigt token, 401 ved ugyldigt.
export async function checkSwedbankConfig(cfg: SwedbankConfig): Promise<string | null> {
  try {
    await call(cfg, 'GET', '/psp/paymentorders/00000000-0000-0000-0000-000000000000')
    return null
  } catch (e) {
    if (e instanceof SwedbankError) {
      if (e.status === 401 || e.status === 403) return `Swedbank Pay (${cfg.env === 'test' ? 'test' : 'produktion'}) afviste access token`
      return null    // 404/400 = token accepteret
    }
    return `Kunne ikke nå Swedbank Pay: ${e instanceof Error ? e.message : String(e)}`
  }
}
