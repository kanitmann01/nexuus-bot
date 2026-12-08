import { execFileSync } from 'node:child_process'

interface ProcessEntry {
  readonly pid: number
  readonly parentPid: number
  readonly name: string
}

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
const parseWindowsProcesses = (output: string): ProcessEntry[] => {
  const parsed: unknown = JSON.parse(output)
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows.flatMap((row) => {
    const entry = toWindowsEntry(row)
    return entry === null ? [] : [entry]
  })
}

const parsePosixProcesses = (output: string): ProcessEntry[] =>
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

/**
 * Lists every process the OS will report, or null when this platform cannot be
 * inspected (an unsupported OS, a missing shell, or a refused command).
 */
const listProcesses = (): ProcessEntry[] | null => {
  try {
    if (process.platform === 'win32') {
      const output = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
      )
      return parseWindowsProcesses(output)
    }
    const output = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return parsePosixProcesses(output)
  } catch {
    return null
  }
}

const executableName = (name: string): string => name.split(/[\\/]/).pop() ?? name

const isPython = (name: string): boolean => /^python/i.test(executableName(name))

/**
 * Names of the Python processes running under `rootPid`, or null when the
 * process tree cannot be read on this platform. An empty array is the proof
 * that the whole tree is the app's own (Electron/Node) processes.
 */
export const pythonProcessesUnder = (rootPid: number): string[] | null => {
  const processes = listProcesses()
  if (processes === null || !processes.some((entry) => entry.pid === rootPid)) {
    return null
  }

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
