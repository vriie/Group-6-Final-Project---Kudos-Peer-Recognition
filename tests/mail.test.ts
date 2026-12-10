import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Db } from '../server/db.ts';
import { Mailer, SmtpTransport } from '../server/mail.ts';
import type { Transport } from '../server/mail.ts';

/** A tiny fake SMTP server that records the DATA payload. */
function fakeSmtp(): Promise<{ port: number; messages: string[]; close: () => void }> {
  const messages: string[] = [];
  const server = net.createServer((sock) => {
    let inData = false;
    let data = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      for (const part of chunk.toString().split('\r\n').filter((x, i, a) => x !== '' || i < a.length - 1)) {
        if (inData) {
          if (part === '.') { inData = false; messages.push(data); data = ''; sock.write('250 queued\r\n'); } else data += part + '\r\n';
          continue;
        }
        const c = part.toUpperCase();
        if (c.startsWith('EHLO')) sock.write('250-fake\r\n250 8BITMIME\r\n');
        else if (c.startsWith('DATA')) { inData = true; sock.write('354 go\r\n'); }
        else if (c.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: (server.address() as net.AddressInfo).port, messages, close: () => server.close() })));
}

test('SmtpTransport delivers a UTF-8 message through a real SMTP conversation', async () => {
  const smtp = await fakeSmtp();
  const t = new SmtpTransport({ host: '127.0.0.1', port: smtp.port, secure: false, from: 'Recognition <no-reply@x.test>' });
  await t.send({ to: 'bob@x.test', subject: 'Reward approved 🎁\r\nBcc: evil@x.test', body: 'Hello .\r\n.\r\nline' });
  smtp.close();
  assert.equal(smtp.messages.length, 1);
  const m = smtp.messages[0]!;
  assert.match(m, /To: bob@x.test/);
  assert.match(m, /Subject: =\?UTF-8\?B\?/);
  assert.ok(!/^Bcc:/m.test(m), 'header injection is neutralised');
  const body = Buffer.from(m.split('\r\n\r\n')[1]!.replace(/\r\n/g, ''), 'base64').toString();
  assert.match(body, /Hello \./);
});

test('Mailer retries failed deliveries and marks them failed after 3 attempts', async () => {
  const db = new Db(':memory:');
  let calls = 0;
  const flaky: Transport = { async send() { calls++; throw new Error('down'); } };
  const mailer = new Mailer(db, flaky, 'http://app');
  mailer.enqueue(1, 'a@b.test', 'Hi', 'Body');
  for (let i = 0; i < 4; i++) await mailer.flush();
  assert.equal(calls, 3);
  assert.equal(db.get<{ status: string }>('SELECT status FROM email_outbox')!.status, 'failed');
  db.close();
});
