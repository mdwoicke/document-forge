// The covering email for a pack, and an unsent .eml draft carrying the Word file. Nothing here sends anything: the
// person opens the draft (or the mailto: link) in their own mail program, adds the recipient and sends it.
import type { PackEmail, PackModel, SharePack } from '../../../shared/share.ts';
import { plural } from '../docs/builder.ts';
import { dateWords } from './common.ts';

const NOUN: Record<SharePack['kind'], [string, string]> = {
  questions: ['question', 'questions'], assumptions: ['working assumption', 'working assumptions'], decisions: ['decision', 'decisions'],
  wording: ['requirement', 'requirements'], partner: ['item', 'items'], combined: ['item', 'items'],
};

function slug(s: string): string {
  return (s || 'Pack').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'Pack';
}

/** "VEEF-PK-007-Questions-for-the-Enrollment-Operations-Manager.docx" */
export function packFileName(pack: SharePack, model: PackModel, ext: string): string {
  return `${slug(pack.id)}-${slug(model.pack.title).slice(0, 80).replace(/-+$/, '')}.${ext.replace(/[^a-z0-9]/gi, '')}`;
}

/** Count of blocking items, from the opening's figures. */
function blockingOf(model: PackModel): number {
  return Number(model.pack.figures?.find((f) => /blocking|conflicts/i.test(f.label))?.value ?? 0) || 0;
}

export function packEmail(pack: SharePack, model: PackModel): PackEmail {
  const n = pack.items.length;
  const [one, many] = NOUN[pack.kind];
  const blocking = blockingOf(model);
  const by = dateWords(model.pack.replyBy ?? pack.replyBy);
  const subject = `[${pack.id}] ${model.pack.title} - ${model.pack.projectName}`;
  const lines = [
    'Hello,',
    '',
    `Attached is a short document for the ${model.pack.preparedFor} about ${model.pack.projectName}: "${model.pack.title}".`,
    '',
    `It covers ${plural(n, one, many)}${blocking ? `, ${blocking} of which ${blocking === 1 ? 'is' : 'are'} holding up work` : ''}. Each item stands on its own, so it can be answered in any order.`,
    ...(by ? ['', `We would be grateful for your reply by ${by}.`] : []),
    '',
    'How to reply: fill in the empty boxes in the attached document, keep the reference numbers as they are, save it and send it back to me. Or reply to this email, quoting each reference number with your answer.',
    ...(model.pack.note ? ['', model.pack.note] : []),
    '',
    `Reference: ${pack.id}`,
    '',
    'Thank you,',
    model.pack.from ?? pack.from ?? '',
  ];
  const body = lines.join('\n').replace(/\n+$/, '\n');
  const attachmentName = packFileName(pack, model, 'docx');
  return { subject, body, attachmentName, mailto: `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` };
}

/** RFC 2047 encoding for a header value that is not plain ASCII. */
function headerWord(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, (m) => `${m}\r\n`);

/**
 * An unsent email draft (.eml): X-Unsent: 1 so Outlook and Mail open it as a new message ready to send, no To or
 * From address, a plain-text body and the Word file attached as base64. CRLF line endings throughout.
 */
export function packEml(email: PackEmail, docx: Buffer, date = new Date()): Buffer {
  const boundary = `----=_ForgePack_${Buffer.from(email.subject).toString('hex').slice(0, 16)}_${docx.length}`;
  const fileName = email.attachmentName.replace(/["\\\r\n]/g, '_');
  const lines = [
    'X-Unsent: 1',
    `Subject: ${headerWord(email.subject)}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    'This is a multi-part message in MIME format.',
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(email.body.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64')).replace(/\r\n$/, ''),
    '',
    `--${boundary}`,
    `Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document; name="${fileName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${fileName}"`,
    '',
    wrap76(docx.toString('base64')).replace(/\r\n$/, ''),
    '',
    `--${boundary}--`,
    '',
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8');
}
