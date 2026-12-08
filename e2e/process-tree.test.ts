import { describe, expect, it } from 'vitest'
import {
  findPythonProcesses,
  inspectProcessTree,
  type ProcessEntry,
  parsePosixProcesses,
  parseWindowsProcesses,
} from './process-tree'

const entry = (pid: number, parentPid: number, name: string): ProcessEntry => ({
  pid,
  parentPid,
  name,
})

describe('parseWindowsProcesses', () => {
  it('parses the bare object Get-CimInstance emits for a single row', () => {
    const output = '{"ProcessId":10,"ParentProcessId":4,"Name":"python.exe"}'

    expect(parseWindowsProcesses(output)).toEqual([entry(10, 4, 'python.exe')])
  })

  it('parses multiple rows and drops malformed ones', () => {
    const output = JSON.stringify([
      { ProcessId: 10, ParentProcessId: 4, Name: 'Nexuus Bot.exe' },
      { ProcessId: 'not-a-number', ParentProcessId: 4, Name: 'python.exe' },
      { ProcessId: 12, ParentProcessId: 10, Name: 'node.exe' },
      null,
      'garbage',
    ])

    expect(parseWindowsProcesses(output)).toEqual([
      entry(10, 4, 'Nexuus Bot.exe'),
      entry(12, 10, 'node.exe'),
    ])
  })
})

describe('parsePosixProcesses', () => {
  it('keeps command paths that contain spaces', () => {
    const output = [
      '  10   4 /Applications/Nexuus Bot.app/Contents/MacOS/Nexuus Bot',
      '  11  10 /usr/bin/python3',
      '',
    ].join('\n')

    expect(parsePosixProcesses(output)).toEqual([
      entry(10, 4, '/Applications/Nexuus Bot.app/Contents/MacOS/Nexuus Bot'),
      entry(11, 10, '/usr/bin/python3'),
    ])
  })

  it('ignores empty and malformed lines', () => {
    expect(parsePosixProcesses('\nnot a process\n   \n42 1 node\n')).toEqual([entry(42, 1, 'node')])
  })
})

describe('findPythonProcesses', () => {
  it('finds a Python child and grandchild but not an unrelated process', () => {
    const processes = [
      entry(1, 0, 'Nexuus Bot.exe'),
      entry(2, 1, 'python.exe'),
      entry(3, 2, 'pythonw.exe'),
      entry(4, 0, 'other-python.exe'),
      entry(5, 1, 'node.exe'),
    ]

    expect(findPythonProcesses(processes, 1)).toEqual(['python.exe', 'pythonw.exe'])
  })

  it('matches py.exe as Python', () => {
    expect(findPythonProcesses([entry(1, 0, 'app.exe'), entry(2, 1, 'py.exe')], 1)).toEqual([
      'py.exe',
    ])
  })

  it('terminates on a parent-pid cycle', () => {
    const processes = [entry(1, 2, 'python.exe'), entry(2, 1, 'node.exe')]

    expect(findPythonProcesses(processes, 1)).toEqual([])
  })
})

describe('inspectProcessTree', () => {
  it('reports the Python processes under the root', () => {
    const result = inspectProcessTree(1, () => ({
      processes: [entry(1, 0, 'Nexuus Bot.exe'), entry(2, 1, 'python.exe')],
    }))

    expect(result).toEqual({ ok: true, python: ['python.exe'] })
  })

  it('fails with the root pid when it is missing from the process list', () => {
    const result = inspectProcessTree(99, () => ({ processes: [entry(1, 0, 'Nexuus Bot.exe')] }))

    expect(result).toEqual({ ok: false, reason: expect.stringContaining('99') })
  })

  it('carries the lister error into the reason', () => {
    expect(inspectProcessTree(1, () => ({ error: 'powershell.exe is missing' }))).toEqual({
      ok: false,
      reason: 'powershell.exe is missing',
    })
  })
})
