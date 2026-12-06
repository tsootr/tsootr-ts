/**
 * @tsootr/mail: mails defined with `defineMail()` and rendered in the recipient's locale, an escaping `html`
 * template, CSS inlined and a text part derived, a `Mailer` that sends now or queues (`@tsootr/queue`), and
 * transports: SMTP (own client), Resend, Postmark, Brevo, Alibaba Cloud DirectMail, log, array.
 */
export { type AlibabaConfig, AlibabaTransport, alibabaSignature, percentEncode } from './alibaba'
export { type AttachmentOptions, diskAttachment, fileAttachment, type ReadableDisk } from './attachments'
export { MailFake, type SentMail } from './fake'
export { escapeHtml, html, htmlToText, inlineCss, SafeHtml } from './html'
export {
  defineMail,
  type MailConfig,
  type MailContent,
  type MailDefinition,
  Mailer,
  type MailOptions,
  type MailRenderContext,
} from './mail'
export {
  type Address,
  type AddressLike,
  type Attachment,
  address,
  formatAddress,
  type Message,
  toMime,
  typeOfName,
} from './message'
export { MailPreviewCommand, MailProvider, MakeMailCommand } from './provider'
export { type SmtpConfig, SmtpError, sendSmtp } from './smtp'
export {
  ArrayTransport,
  BrevoTransport,
  createTransport,
  LogTransport,
  PostmarkTransport,
  ResendTransport,
  SmtpTransport,
  type Transport,
  type TransportConfig,
} from './transports'
