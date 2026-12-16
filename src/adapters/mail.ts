import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { env, useReal } from '../env.js';

export interface Outgoing { to: string[]; subject: string; text: string; inReplyTo?: string; references?: string[] }
export interface Inbound { messageId: string; inReplyTo: string | null; from: string; subject: string; text: string; authenticated: boolean; date?: Date }
export interface Mailer { name: string; send(m: Outgoing): Promise<string>; poll(since: Date, handle: (m: Inbound) => Promise<void>): Promise<number> }

let smtp: ReturnType<typeof nodemailer.createTransport> | null = null;
export class GmailMailer implements Mailer {
  name = 'gmail';
  async send(m: Outgoing) {
    smtp ??= nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, pool: true, maxConnections: 2, auth: { user: env.gmailUser, pass: env.gmailPass } });
    const info = await smtp.sendMail({ from: `Executive Outcomes <${env.gmailUser}>`, to: m.to, subject: m.subject, text: m.text, inReplyTo: m.inReplyTo, references: m.references });
    return String(info.messageId);
  }
  /** Reads UNSEEN INBOX mail that arrived after `since`; marks each seen after the handler stores it. Older unread mail is never touched. */
  async poll(since: Date, handle: (m: Inbound) => Promise<void>) {
    const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: env.gmailUser, pass: env.gmailPass }, logger: false });
    let n = 0;
    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      try {
        const uids = (await client.search({ seen: false, since }, { uid: true })) || [];
        const fresh: number[] = [];
        if (uids.length) for await (const m of client.fetch(uids, { uid: true, internalDate: true }, { uid: true })) if (m.internalDate && new Date(m.internalDate as any) >= since) fresh.push(m.uid);
        const raw: { uid: number; source: Buffer }[] = [];
        if (fresh.length) for await (const m of client.fetch(fresh, { uid: true, source: true }, { uid: true })) if (m.source) raw.push({ uid: m.uid, source: m.source });
        for (const r of raw.sort((a, b) => a.uid - b.uid)) {
          const p = await simpleParser(r.source);
          const auth = String(p.headers.get('authentication-results') ?? '');
          // Gmail stamps Authentication-Results; require DKIM or SPF pass so a forged From: line cannot steer the rules.
          const authenticated = /dkim=pass/i.test(auth) || /spf=pass/i.test(auth);
          await handle({ messageId: p.messageId ?? `<imap-${r.uid}@gmail>`, inReplyTo: p.inReplyTo ?? null, from: (p.from?.value?.[0]?.address ?? '').toLowerCase(), subject: p.subject ?? '', text: p.text ?? '', authenticated, date: p.date ?? undefined });
          await client.messageFlagsAdd([r.uid], ['\\Seen'], { uid: true }); n++;
        }
      } finally { lock.release(); }
    } catch (e: any) { throw new Error(`IMAP: ${e.message}${e.responseText ? ' — ' + e.responseText : ''}${e.authenticationFailed ? ' (login refused)' : ''}`); }
    finally { await client.logout().catch(() => {}); }
    return n;
  }
}
/** Console mailer for demo/tests: records what would have been sent; inbox is an in-memory queue. */
export class ConsoleMailer implements Mailer {
  name = 'console'; sent: Outgoing[] = []; inbox: Inbound[] = [];
  async send(m: Outgoing) { this.sent.push(m); return `<console-${this.sent.length}@local>`; }
  async poll(_s: Date, handle: (m: Inbound) => Promise<void>) { const batch = this.inbox.splice(0); for (const m of batch) await handle(m); return batch.length; }
}
let inst: Mailer | null = null;
export const getMailer = (): Mailer => (inst ??= useReal.mail() ? new GmailMailer() : new ConsoleMailer());
export const setMailer = (m: Mailer | null) => { inst = m; };
