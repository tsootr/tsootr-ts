/**
 * @tsootr/notification: one notification over several channels (SMS through Africa's Talking or Twilio, WhatsApp
 * Cloud API, mail, an in-app inbox, custom channels), built in the recipient's locale, one job per delivery, a
 * record per delivery, and a fake for tests.
 */
export {
  AfricasTalkingSms,
  type Channel,
  type ChannelConfig,
  ChannelError,
  createChannel,
  LogChannel,
  ManualChannel,
  type Outbound,
  TwilioSms,
  WhatsAppCloud,
} from './channels'
export { NotificationFake } from './fake'
export {
  defineNotification,
  E164,
  type MailMessage,
  type MessageContext,
  type NotificationDefinition,
  type NotificationMessages,
  type Recipient,
  routeFor,
  type WhatsAppMessage,
} from './notification'
export {
  type Delivery,
  type DeliveryStatus,
  type InboxItem,
  type NotificationConfig,
  type NotificationStore,
  Notifier,
} from './notifier'
export { MakeNotificationCommand, NotificationProvider } from './provider'
