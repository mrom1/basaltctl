import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultInstallDir, parseModelTable } from '../../src/main/install'
import { carryOverAddedDlls } from '../../src/main/updates'

describe('model suggestions from Basalt\'s README', () => {
  it('reads the Models table rows (Basalt 0.7.3)', () => {
    const readme = [
      '| Model | Context | Drafter | Images | Pack | Precision |',
      '|---|---|---|---|---|---|',
      '| [Qwen3.8-Flash-Next](docs/models/qwen38-flash-next.md) | 262K, longer with YaRN | MTP | yes | [Hugging Face](https://huggingface.co/jesdga/Qwen3.8-Flash-Next-Basalt) | [precision](docs/precision/qwen38-flash-next.md) |',
      '| [Qwen4-35B-A3B](docs/models/qwen4-35b-a3b.md) | 1M | DFlash 2, MTP | yes | [Hugging Face](https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt) ([STQ](docs/models/qwen4-35b-a3b.md#community-stq-packs)) | [precision](docs/precision/qwen4-35b-a3b.md) |',
      '| [ERNIE-5.5-Flash](docs/models/ernie55.md) | 1M | DSpark | no | [Hugging Face](https://huggingface.co/florian862-art/ERNIE-5.5-Flash-Preview-Basalt) | [precision](docs/precision/ernie55.md) |',
      '| [Gemma 4](docs/models/gemma4.md) | 262K | assistant drafter | 26B A4B and 31B | [Hugging Face](https://huggingface.co/jesdga/Gemma-4-Basalt) | [precision](docs/precision/gemma4.md) |',
      '| [GLM-5.3-Flash](docs/models/glm-5-3-flash.md) | the pack\'s own | next-n, off by default | no | [convert from Unsloth\'s GGUFs](docs/models/glm-5-3-flash.md#pack) | [precision](x) |'
    ].join('\n')
    expect(parseModelTable(readme)).toEqual([
      { name: 'Qwen3.8-Flash-Next', repo: 'jesdga/Qwen3.8-Flash-Next-Basalt', context: '262K, longer with YaRN', note: 'images' },
      { name: 'Qwen4-35B-A3B', repo: 'jesdga/Qwen4-35B-A3B-Basalt', context: '1M', note: 'images' },
      { name: 'ERNIE-5.5-Flash', repo: 'florian862-art/ERNIE-5.5-Flash-Preview-Basalt', context: '1M', note: '' },
      { name: 'Gemma 4', repo: 'jesdga/Gemma-4-Basalt', context: '262K', note: 'images (26B A4B and 31B)' }
    ])
  })
})

describe('setup paths', () => {
  it('installs Basalt beside the app folder by default', () => {
    expect(defaultInstallDir('D:\\Tools\\basaltctl')).toBe(join('D:\\Tools', 'basalt'))
  })
})

describe('carryOverAddedDlls', () => {
  it('keeps cuBLAS and FFmpeg across a bin swap, but not an old release\'s own DLLs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'basaltctl-carry-'))
    const oldBin = join(dir, 'old')
    const newBin = join(dir, 'new')
    await mkdir(oldBin)
    await mkdir(newBin)
    for (const f of ['cublas64_13.dll', 'cublasLt64_13.dll', 'avformat-63.dll', 'swscale-9.dll', 'basalt_engine_helper.dll', 'basalt.exe']) await writeFile(join(oldBin, f), 'old')
    await writeFile(join(newBin, 'basalt.exe'), 'new')
    await writeFile(join(newBin, 'avformat-63.dll'), 'shipped by the new release')

    expect((await carryOverAddedDlls(oldBin, newBin)).sort()).toEqual(['cublas64_13.dll', 'cublasLt64_13.dll', 'swscale-9.dll'])
    expect((await readdir(newBin)).sort()).toEqual(['avformat-63.dll', 'basalt.exe', 'cublas64_13.dll', 'cublasLt64_13.dll', 'swscale-9.dll'])
    await rm(dir, { recursive: true, force: true })
  })
})
