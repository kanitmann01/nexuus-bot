/**
 * The activity CSV save seam: main owns both the native dialog and the write,
 * so a cancelled dialog can never look like a saved file. Dependencies are
 * injected so the success, cancel and write-failure paths are node-testable
 * without a real dialog.
 */
export interface SaveActivityDialogOptions {
  readonly title: string
  readonly defaultPath: string
  readonly filters: { name: string; extensions: string[] }[]
}

export interface SaveActivityDialogResult {
  readonly canceled: boolean
  readonly filePath?: string | undefined
}

export interface SaveActivityExportDeps {
  readonly showSaveDialog: (options: SaveActivityDialogOptions) => Promise<SaveActivityDialogResult>
  readonly writeFile: (path: string, contents: string) => void
  readonly defaultPath: string
}

export const createSaveActivityExport =
  (deps: SaveActivityExportDeps) =>
  async (csv: string): Promise<{ saved: boolean; path?: string }> => {
    const result = await deps.showSaveDialog({
      title: 'Export activity trail',
      defaultPath: deps.defaultPath,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (result.canceled || !result.filePath) return { saved: false }
    deps.writeFile(result.filePath, csv)
    return { saved: true, path: result.filePath }
  }
