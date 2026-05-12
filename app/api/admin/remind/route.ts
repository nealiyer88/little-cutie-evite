import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase'
import { sendReminderEmail } from '@/lib/email'

const SEND_DELAY_MS = 600
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function POST(req: NextRequest) {
  const isAuth = req.cookies.get('admin_auth')?.value === '1'
  if (!isAuth) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  }

  let onlyEmails: string[] | null = null
  let force = false
  try {
    const body = await req.json()
    if (Array.isArray(body?.emails) && body.emails.length > 0) {
      onlyEmails = body.emails.map((e: string) => e.trim().toLowerCase())
    }
    if (body?.force === true) force = true
  } catch {}

  const supabase = createServerClient()
  let query = supabase
    .from('rsvps')
    .select('id, name, email, adult_count, child_count, guest_count, reminder_sent_at')
    .eq('status', 'attending')

  if (onlyEmails) {
    query = query.in('email', onlyEmails)
  } else if (!force) {
    query = query.is('reminder_sent_at', null)
  }

  const { data, error } = await query

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const recipients = (data ?? []).filter(r => r.email?.trim())
  const results: { email: string; name: string; ok: boolean; error?: string }[] = []

  for (let i = 0; i < recipients.length; i++) {
    const r = recipients[i]
    try {
      await sendReminderEmail({
        to: r.email!.trim(),
        name: r.name,
        adult_count: r.adult_count ?? r.guest_count ?? 1,
        child_count: r.child_count ?? 0,
      })
      await supabase
        .from('rsvps')
        .update({ reminder_sent_at: new Date().toISOString() })
        .eq('id', r.id)
      results.push({ email: r.email!, name: r.name, ok: true })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[remind] Failed for', r.email, '-', msg)
      results.push({ email: r.email!, name: r.name, ok: false, error: msg })
    }
    if (i < recipients.length - 1) await sleep(SEND_DELAY_MS)
  }

  const sent = results.filter(r => r.ok).length
  const failed = results.filter(r => !r.ok)
  const skipped = (data?.length ?? 0) - recipients.length

  return NextResponse.json({
    sent,
    failed: failed.length,
    skipped,
    failures: failed,
    results,
  })
}
