import net from 'node:net';
import tls from 'node:tls';
import type { Db } from './db.ts';
import { now } from './db.ts';

export interface MailMessage {
  to: string;
  subject: string;
  body: string;
}
export interface Transport {
  send(msg: MailMessage): Promise<void>;
}

const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/** Logs instead of sending: used when SMTP is not configured. */
export class ConsoleTransport implements Transport {
  private quiet: boolean;
  constructor(quiet = false) {
    this.quiet = quiet;
  }
  async send(m: MailMessage): Promise<void> {
    if (!this.quiet) console.log(`[email] to=${m.to} subject="${m.subject}"`);
  }
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

/** Minimal SMTP client (EHLO, optional AUTH LOGIN, MAIL/RCPT/DATA). Use implicit TLS (port 465) or a trusted relay. */
export class SmtpTransport implements Transport {
  private cfg: SmtpConfig;
  constructor(cfg: SmtpConfig) {
    this.cfg = cfg;
  }

  send(m: MailMessage): Promise<void> {
    const { host, port, secure, user, pass, from } = this.cfg;
    return new Promise((resolve, reject) => {
      const sock: net.Socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
      sock.setTimeout(15000, () => done(new Error('SMTP timeout')));
      let buf = '';
      let waiter: ((code: number, text: string) => void) | null = null;
      let finished = false;
      const done = (err?: Error) => {
        if (finished) return;
        finished = true;
        sock.destroy();
        err ? reject(err) : resolve();
      };
      sock.on('error', done);
      sock.on('data', (d) => {
        buf += d.toString();
        // A reply is complete when its last line is "NNN text" (no dash after the code).
        const lines = buf.split('\r\n');
        const last = lines.length > 1 ? lines[lines.length - 2]! : '';
        if (/^\d{3} /.test(last) && buf.endsWith('\r\n')) {
          const text = buf;
          buf = '';
          waiter?.(Number(last.slice(0, 3)), text);
        }
      });
      const reply = () => new Promise<{ code: number; text: string }>((res) => (waiter = (code, text) => res({ code, text })));
      const cmd = async (line: string, ok: number[]) => {
        const p = reply();
        sock.write(line + '\r\n');
        const r = await p;
        if (!ok.includes(r.code)) throw new Error(`SMTP ${r.code}: ${r.text.trim()}`);
      };
      (async () => {
        const greet = reply();
        await greet.then((r) => {
          if (r.code !== 220) throw new Error('SMTP greeting failed');
        });
        await cmd('EHLO recognition.local', [250]);
        if (user && pass) {
          await cmd('AUTH LOGIN', [334]);
          await cmd(Buffer.from(user).toString('base64'), [334]);
          await cmd(Buffer.from(pass).toString('base64'), [235]);
        }
        const fromAddr = /<([^>]+)>/.exec(from)?.[1] ?? from;
        await cmd(`MAIL FROM:<${clean(fromAddr)}>`, [250]);
        await cmd(`RCPT TO:<${clean(m.to)}>`, [250, 251]);
        await cmd('DATA', [354]);
        const subj = /^[\x20-\x7e]*$/.test(m.subject) ? clean(m.subject) : `=?UTF-8?B?${Buffer.from(clean(m.subject)).toString('base64')}?=`;
        const bodyB64 = Buffer.from(m.body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
        const msg = [
          `From: ${clean(from)}`,
          `To: ${clean(m.to)}`,
          `Subject: ${subj}`,
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=utf-8',
          'Content-Transfer-Encoding: base64',
          '',
          bodyB64,
        ].join('\r\n');
        await cmd(msg + '\r\n.', [250]);
        await cmd('QUIT', [221]).catch(() => {});
        done();
      })().catch((e) => done(e));
    });
  }
}

/** Notification Service: persists emails to an outbox, then delivers them in the background. */
export class Mailer {
  private flushing = false;
  private db: Db;
  private transport: Transport;
  private appUrl: string;
  constructor(db: Db, transport: Transport, appUrl: string) {
    this.db = db;
    this.transport = transport;
    this.appUrl = appUrl;
  }

  /** Call inside the request's transaction so the email is only queued if the action succeeds. */
  enqueue(companyId: number, to: string, subject: string, body: string): void {
    this.db.run(
      'INSERT INTO email_outbox (company_id, to_email, subject, body, created_at) VALUES (?,?,?,?,?)',
      companyId, clean(to), clean(subject), `${body}\n\n— ${this.appUrl}`, now(),
    );
  }

  kick(): void {
    setImmediate(() => void this.flush());
  }

  async flush(): Promise<number> {
    if (this.flushing) return 0;
    this.flushing = true;
    let sent = 0;
    try {
      const rows = this.db.all<{ id: number; to_email: string; subject: string; body: string }>(
        "SELECT id, to_email, subject, body FROM email_outbox WHERE status = 'queued' ORDER BY id LIMIT 50",
      );
      for (const r of rows) {
        try {
          await this.transport.send({ to: r.to_email, subject: r.subject, body: r.body });
          this.db.run("UPDATE email_outbox SET status='sent', attempts=attempts+1 WHERE id=?", r.id);
          sent++;
        } catch (e) {
          this.db.run(
            "UPDATE email_outbox SET attempts=attempts+1, error=?, status=CASE WHEN attempts+1 >= 3 THEN 'failed' ELSE 'queued' END WHERE id=?",
            String((e as Error).message).slice(0, 300), r.id,
          );
        }
      }
    } finally {
      this.flushing = false;
    }
    return sent;
  }
}
