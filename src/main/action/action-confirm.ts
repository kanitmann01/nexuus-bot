import { extractAddress } from '../../shared/action'
import { MAIL_THREAD_ITEM_PREFIX } from '../../shared/mail'

/** What a native confirmation needs to display and decide one action. */
export interface ConfirmableAction {
  readonly action: string
  readonly params: Readonly<Record<string, string>>
  /** What main resolved for a reply: the real recipient and Re: subject. */
  readonly reply?: { readonly to: string; readonly subject: string } | undefined
}

export interface MessageBoxOptions {
  readonly type?: 'none' | 'info' | 'error' | 'question' | 'warning'
  readonly buttons?: string[]
  readonly defaultId?: number
  readonly cancelId?: number
  readonly noLink?: boolean
  readonly message: string
  readonly detail?: string
}

export type ShowMessageBox = (options: MessageBoxOptions) => Promise<{ response: number }>

export interface ActionConfirmOptions {
  readonly showMessageBox: ShowMessageBox
  readonly env?: Record<string, string | undefined>
}

export interface ActionConfirm {
  confirm(action: ConfirmableAction): Promise<boolean>
}

const APPROVE = 'Approve'
const CANCEL = 'Cancel'

/** A mail thread's display name: its id without the mail watch's prefix (D70/D78). */
const threadName = (itemId: string | undefined): string => {
  const id = itemId ?? ''
  return id.startsWith(MAIL_THREAD_ITEM_PREFIX) ? id.slice(MAIL_THREAD_ITEM_PREFIX.length) : id
}

const describe = (action: ConfirmableAction): { message: string; detail: string } => {
  switch (action.action) {
    case 'inbox.mark_read':
      return {
        message: 'Mark inbox item as read?',
        detail: `Item ID: ${action.params.itemId ?? ''}`,
      }
    case 'commitment.add':
      return {
        message: 'Add this commitment?',
        detail: `Commitment: ${action.params.text ?? ''}`,
      }
    case 'commitment.complete':
      return {
        message: 'Finish this commitment?',
        detail: `Commitment ID: ${action.params.commitmentId ?? ''}`,
      }
    case 'commitment.dismiss':
      return {
        message: 'Set this commitment aside?',
        detail: `Commitment ID: ${action.params.commitmentId ?? ''}`,
      }
    case 'mail.send':
      return {
        message: 'Open this email in your mail app?',
        detail: `To: ${extractAddress(action.params.to ?? '') ?? (action.params.to ?? '')}\nSubject: ${action.params.subject ?? ''}\n\n${action.params.body ?? ''}`,
      }
    case 'mail.reply':
      // The resolved target main put on the proposal: the real recipient and
      // subject, not the thread's opaque id.
      return {
        message: 'Open this reply in your mail app?',
        detail: `Reply to: ${action.reply?.to ?? threadName(action.params.itemId)}\nSubject: ${action.reply?.subject ?? ''}\n\n${action.params.body ?? ''}`,
      }
    case 'mail.file':
      return {
        message: 'File this thread as handled?',
        detail: `Thread: ${threadName(action.params.itemId)}\nThe item leaves your inbox and will not come back.`,
      }
    default:
      return {
        message: 'Apply this action?',
        detail: `Action: ${action.action}\nTarget: ${JSON.stringify(action.params)}`,
      }
  }
}

/**
 * The main-owned native confirmation. The renderer can only ask for it; only
 * this dialog's explicit Approve result counts as consent, and Cancel is both
 * the default and the cancel button. The env switch is read once, at
 * construction, from `process.env.NEXUUS_E2E_AUTO_CONFIRM` (or the injected
 * env), so a packaged E2E run can approve while the renderer can never set it.
 */
export const createActionConfirm = ({
  showMessageBox,
  env = process.env,
}: ActionConfirmOptions): ActionConfirm => {
  const autoConfirm = env.NEXUUS_E2E_AUTO_CONFIRM === '1'
  return {
    async confirm(action: ConfirmableAction): Promise<boolean> {
      if (autoConfirm) return true
      const { message, detail } = describe(action)
      const { response } = await showMessageBox({
        type: 'question',
        buttons: [APPROVE, CANCEL],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        message,
        detail,
      })
      return response === 0
    },
  }
}
