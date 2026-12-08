import { execFileSync } from 'node:child_process'

export interface ProcessEntry {
  readonly pid: number
  readonly parentPid: number
  readonly name: string
}

/** The OS process list, or why it could not be read. */
export type ProcessList =
  | { readonly processes: readonly ProcessEntry[] }
  | { readonly error: string }

export type ProcessLister = () => ProcessList

/** Whether the app's process tree could be inspected, and the Python in it. */
export type ProcessTreeInspection =
  | { readonly ok: true; readonly python: readonly string[] }
  | { readonly ok: false; readonly reason: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Reads a Win32_Process JSON row without trusting its shape. */
const toWindowsEntry = (row: unknown): ProcessEntry | null => {
  if (!isRecord(row)) {
    return null
  }
  const { ProcessId, ParentProcessId, Name } = row
  if (
    typeof ProcessId !== 'number' ||
    typeof ParentProcessId !== 'number' ||
    typeof Name !== 'string'
  ) {
    return null
  }
  return { pid: ProcessId, parentPid: ParentProcessId, name: Name }
}

/** `Get-CimInstance` emits an array for many rows but a bare object for one. */
export const parseWindowsProcesses = (output: string): ProcessEntry[] => {
  const parsed: unknown = JSON.parse(output)
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows.flatMap((row) => {
    const entry = toWindowsEntry(row)
    return entry === null ? [] : [entry]
  })
}

export const parsePosixProcesses = (output: string): ProcessEntry[] =>
  output.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    if (!match) {
      return []
    }
    const [, pid, parentPid, name] = match
    if (pid === undefined || parentPid === undefined || name === undefined) {
      return []
    }
    return [{ pid: Number(pid), parentPid: Number(parentPid), name }]
  })

const readCommand = (command: string, args: readonly string[]): string =>
  execFileSync(command, [...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  })

/**
 * Lists every process the OS will report, or the reason it could not (an
 * unsupported OS, a missing shell, or a refused command).
 */
const listProcesses = (): ProcessList => {
  try {
    if (process.platform === 'win32') {
      return {
        processes: parseWindowsProcesses(
          readCommand('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress',
          ]),
        ),
      }
    }
    return {
      processes: parsePosixProcesses(readCommand('ps', ['-axo', 'pid=,ppid=,comm='])),
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

const executableName = (name: string): string => name.split(/[\\/]/).pop() ?? name

/** Python is `python*` on every OS and `py.exe` on Windows. */
const isPython = (name: string): boolean => {
  const executable = executableName(name).toLowerCase()
  return executable.startsWith('python') || executable === 'py' || executable === 'py.exe'
}

/**
 * Names of the Python processes in the tree rooted at `rootPid`. The root
 * itself is not counted: a Python shell that launched the app is not the app.
 */
export const findPythonProcesses = (
  processes: readonly ProcessEntry[],
  rootPid: number,
): string[] => {
  const childrenOf = new Map<number, ProcessEntry[]>()
  for (const entry of processes) {
    const siblings = childrenOf.get(entry.parentPid)
    if (siblings === undefined) {
      childrenOf.set(entry.parentPid, [entry])
    } else {
      siblings.push(entry)
    }
  }

  const found: string[] = []
  const pending = [rootPid]
  const seen = new Set<number>(pending)
  while (pending.length > 0) {
    const pid = pending.pop()
    if (pid === undefined) {
      break
    }
    for (const child of childrenOf.get(pid) ?? []) {
      if (seen.has(child.pid)) {
        continue
      }
      seen.add(child.pid)
      if (isPython(child.name)) {
        found.push(child.name)
      }
      pending.push(child.pid)
    }
  }
  return found
}

/**
 * Inspects the process tree under `rootPid`. A missing root or an unreadable
 * process list is reported as `ok: false` with the reason, never silently.
 */
export const inspectProcessTree = (
  rootPid: number,
  list: ProcessLister = listProcesses,
): ProcessTreeInspection => {
  const listed = list()
  if ('error' in listed) {
    return { ok: false, reason: listed.error }
  }
  if (!listed.processes.some((entry) => entry.pid === rootPid)) {
    return { ok: false, reason: `process ${rootPid} is not in the process list` }
  }
  return { ok: true, python: findPythonProcesses(listed.processes, rootPid) }
}
