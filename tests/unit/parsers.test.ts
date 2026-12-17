import { describe, expect, it } from 'vitest'
import { parseBenchTable } from '../../src/main/bench'
import { driverMajor } from '../../src/main/checks'
import { parseRequirements, pyprojectDependencies, requirementLines } from '../../src/main/requirements'
import { explainExit } from '../../src/main/exitReasons'
import { pickFfmpegAsset } from '../../src/main/fixes'
import { findWatched, parseTasklist } from '../../src/main/makeRoom'
import { parseHfLink, pickPacks } from '../../src/main/hf'
import { parseGpuProcesses, parseSmiLine } from '../../src/main/gpu'
import { parseNetstatListener } from '../../src/main/util/net'

const line = (text: string): { t: number; text: string; stream: 'out' } => ({ t: 0, text, stream: 'out' })

describe('explainExit', () => {
  it('names missing CUDA DLLs for STATUS_DLL_NOT_FOUND, signed or not', () => {
    expect(explainExit(-1073741515, [], false)).toMatch(/CUDA 13 runtime/)
    expect(explainExit(3221225781, [], false)).toMatch(/CUDA 13 runtime/)
  })

  it('quotes the rejection for a refused config (exit 2), as seen with a BOM', () => {
    const lines = [line('[server] error: --config: not valid JSON: Unexpected UTF-8 BOM (decode using utf-8-sig): line 1 column 1 (char 0)')]
    expect(explainExit(2, lines, false)).toBe('Basalt refused the configuration: --config: not valid JSON: Unexpected UTF-8 BOM (decode using utf-8-sig): line 1 column 1 (char 0)')
  })

  it("prefers Basalt's specific model error over its summary line (seen with an unknown flag)", () => {
    const lines = [
      line("[server] error: model 'qwen4': --config D:\\Tools\\basalt\\basaltctl\\e2e-bad.json: --no-such-flag is not an engine flag"),
      line('[server] error: no model passed its checks'),
      line('[server] stopped')
    ]
    expect(explainExit(2, lines, false)).toBe("Basalt refused the configuration: model 'qwen4': --no-such-flag is not an engine flag")
  })

  it('recognises out-of-memory and port conflicts', () => {
    expect(explainExit(1, [line('CUDA_ERROR_OUT_OF_MEMORY while allocating')], false)).toMatch(/out of memory/)
    expect(explainExit(1, [line('OSError: [WinError 10048] Only one usage of each socket address is normally permitted')], false)).toMatch(/port/)
  })

  it('falls back to the last error-looking line and the exit code', () => {
    expect(explainExit(255, [line('ok'), line('RuntimeError: boom'), line('bye')], true)).toBe('Basalt stopped unexpectedly (exit code 255): RuntimeError: boom')
    expect(explainExit(1, [line('nothing useful')], false)).toBe('Basalt exited before the model was ready (exit code 1).')
  })
})

describe('GPU readings', () => {
  it('parses an nvidia-smi line, N/A fields as null', () => {
    expect(parseSmiLine('0, NVIDIA GeForce RTX 5090, 182.29, 23928, 32607, 40, 49, 402.50, GPU-1a2b', 5)).toEqual({
      t: 5, index: 0, name: 'NVIDIA GeForce RTX 5090', powerW: 182.29, memUsedMib: 23928, memTotalMib: 32607, utilPct: 40, tempC: 49, limitW: 402.5, uuid: 'GPU-1a2b'
    })
    expect(parseSmiLine('0, X, 100, 100, 200, 5, 40, [N/A], GPU-1', 0)?.limitW).toBeNull()
    expect(parseSmiLine('0, X, [N/A], 100, 200, [N/A], 40', 0)?.powerW).toBeNull()
    expect(parseSmiLine('garbage', 0)).toBeNull()
  })

  it('sums per-process VRAM and drops impossible values (the NVIDIA Overlay reported 101 GB)', () => {
    const text = ['1000|NVIDIA Overlay|106006691840', '2000|basalt|19117604864', '3000|Editor|3812622336', '3000|Editor|1048576', 'junk'].join('\r\n')
    expect(parseGpuProcesses(text, 32607)).toEqual([
      { pid: 2000, name: 'basalt', dedicatedMib: 18232 },
      { pid: 3000, name: 'Editor', dedicatedMib: 3637 }
    ])
  })
})

describe('Hugging Face links', () => {
  it('reads the forms people paste', () => {
    expect(parseHfLink('https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt')).toEqual({ repo: 'jesdga/Qwen4-35B-A3B-Basalt' })
    expect(parseHfLink('jesdga/Qwen4-35B-A3B-Basalt')).toEqual({ repo: 'jesdga/Qwen4-35B-A3B-Basalt' })
    expect(parseHfLink('hf.co/jesdga/Qwen4-35B-A3B-Basalt/tree/main/')).toEqual({ repo: 'jesdga/Qwen4-35B-A3B-Basalt', revision: 'main' })
    expect(parseHfLink('https://huggingface.co/owner/X-Basalt/blob/v1.4/Qwen4-35B-A3B-NVFP4-PLE-Q8_0.basalt')).toEqual({ repo: 'owner/X-Basalt', revision: 'v1.4', file: 'Qwen4-35B-A3B-NVFP4-PLE-Q8_0.basalt' })
    expect(parseHfLink('https://huggingface.co/owner/X/resolve/main/sub%20dir/a.basalt')).toEqual({ repo: 'owner/X', revision: 'main', file: 'sub dir/a.basalt' })
  })

  it('refuses what is not a model repository', () => {
    expect(parseHfLink('https://huggingface.co/datasets/a/b')).toBeNull()
    expect(parseHfLink('https://github.com/jesdga95/basalt')).toBeNull()
    expect(parseHfLink('just words')).toBeNull()
  })

  it('offers the .basalt packs with checksums, smallest first, and notes the shipped configs', () => {
    const r = pickPacks([
      { rfilename: 'Qwen4-35B-A3B-NVFP4-PLE-Q8_0.basalt', size: 44624659119, lfs: { sha256: 'c0021c', size: 44624659119 } },
      { rfilename: 'Qwen4-35B-A3B-NVFP4.basalt', lfs: { sha256: '5cbfb2', size: 34384265959 } },
      { rfilename: 'basalt_Q8_0.json', size: 236 },
      { rfilename: 'README.md', size: 4923 },
      { rfilename: 'assets/banner.png', lfs: { sha256: 'aa', size: 1 } }
    ])
    expect(r.packs.map((p) => [p.path, p.bytes, p.sha256])).toEqual([
      ['Qwen4-35B-A3B-NVFP4.basalt', 34384265959, '5cbfb2'],
      ['Qwen4-35B-A3B-NVFP4-PLE-Q8_0.basalt', 44624659119, 'c0021c']
    ])
    expect(r.configs).toEqual(['basalt_Q8_0.json'])
  })
})

describe('netstat', () => {
  it('finds the listener on a port, not a client connection to it', () => {
    const text = [
      'Active Connections',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    127.0.0.1:52100        127.0.0.1:8090         ESTABLISHED     4242',
      '  TCP    127.0.0.1:8090         0.0.0.0:0              LISTENING       23308',
      '  TCP    0.0.0.0:18090          0.0.0.0:0              LISTENING       77'
    ].join('\r\n')
    expect(parseNetstatListener(text, 8090)).toBe(23308)
    expect(parseNetstatListener(text, 9999)).toBeNull()
  })
})

describe('other parsers', () => {
  it("reads basalt-bench's markdown table, mean of mean ± stddev", () => {
    const table = ['| test      |           t/s | accept % | draft len |', '| --------- | ------------: | -------: | --------: |', '| pp16384   | 27431 ± 10033 |        - |         - |', '| tg conv   |       462 ± 7 |     66.5 |      2.37 |', '| tg struct |  1,108.5      |     92.9 |      6.80 |'].join('\n')
    expect(parseBenchTable(table)).toEqual({ pp16384: 27431, 'tg conv': 462, 'tg struct': 1108.5 })
  })

  it('reads pinned requirements and driver branches', () => {
    expect(parseRequirements('# comment\nnumpy==2.5.3\njinja2 == 3.1.6  # pinned\n-r other.txt\npillow==12.3.0; sys_platform == "win32"\n')).toEqual([
      { name: 'numpy', version: '2.5.3' }, { name: 'jinja2', version: '3.1.6' }, { name: 'pillow', version: '12.3.0' }
    ])
    expect(requirementLines('# comment\nnumpy==2.5.3\n-r other.txt\n\njinja2 == 3.1.6  # pinned\n')).toEqual(['numpy==2.5.3', 'jinja2 == 3.1.6'])
    expect(driverMajor('617.42')).toBe(617)
  })

  it("reads [project] dependencies from Basalt 0.8's pyproject.toml", () => {
    const toml = [
      '# The Python side of Basalt',
      '[project]',
      'name = "basalt"',
      'requires-python = ">=3.12"',
      'dependencies = [',
      '    "numpy==2.5.3",',
      '    "pyyaml==6.0.3",      # gguf-py\'s',
      "    'tqdm==4.70.1',",
      ']',
      '',
      '[dependency-groups]',
      'test = [',
      '    "pytest==9.1.1",',
      ']'
    ].join('\n')
    expect(pyprojectDependencies(toml)).toEqual(['numpy==2.5.3', 'pyyaml==6.0.3', 'tqdm==4.70.1'])
    expect(pyprojectDependencies('[project]\ndependencies = ["a==1", "b==2"]\n')).toEqual(['a==1', 'b==2'])
    expect(pyprojectDependencies('[tool.uv]\ndependencies = ["a==1"]\n')).toEqual([])
    expect(driverMajor('n/a')).toBeNull()
  })

  it('picks the newest FFmpeg 6-9 shared win64 build', () => {
    const a = (name: string): { name: string; browser_download_url: string; size: number } => ({ name, browser_download_url: name, size: 1 })
    const pick = pickFfmpegAsset([a('ffmpeg-master-latest-win64-gpl-shared.zip'), a('ffmpeg-n7.1-latest-win64-gpl-shared-7.1.zip'), a('ffmpeg-n9.0-latest-win64-gpl-shared-9.0.zip'), a('ffmpeg-n9.0-latest-win64-lgpl-9.0.zip'), a('ffmpeg-n10.0-latest-win64-gpl-shared-10.0.zip')])
    expect(pick?.name).toBe('ffmpeg-n9.0-latest-win64-gpl-shared-9.0.zip')
  })

  it('finds watched programs in tasklist output, with or without .exe', () => {
    const running = parseTasklist('"Editor.exe","3000","Console","1","3,812,622 K"\r\n"dwm.exe","4000","Console","1","100 K"\r\n')
    expect(findWatched(['Render.exe', 'editor'], running)).toBe('editor')
    expect(findWatched(['Render.exe'], running)).toBeNull()
  })
})
