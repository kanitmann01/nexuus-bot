/** What a native confirmation needs to display and decide one action. */
export interface ConfirmableAction {
  readonly action: string
  readonly params: { readonly itemId: string }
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

const describe = (action: ConfirmableAction): { message: string; detail: string } =>
  action.action === 'inbox.mark_read'
    ? { message: 'Mark inbox item as read?', detail: `Item ID: ${action.params.itemId}` }
    : {
        message: 'Apply this action?',
        detail: `Action: ${action.action}\nItem ID: ${action.params.itemId}`,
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
