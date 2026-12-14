import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from '../../src/renderer/src/components/Markdown'

const html = (md: string): string => renderToStaticMarkup(createElement(Markdown, { text: md }))

describe('release notes as Markdown', () => {
  it('renders headings, lists, emphasis, code and links', () => {
    const out = html('## What\'s new\n\n- **Faster** prefill\n- `--grammar` flag\n\nSee [the docs](https://github.com/x/y).\n\n```\nbasalt serve\n```')
    expect(out).toContain('<div class="md-h md-h2">What&#x27;s new</div>')
    expect(out).toContain('<ul><li><strong>Faster</strong> prefill</li><li><code>--grammar</code> flag</li></ul>')
    expect(out).toContain('<a href="https://github.com/x/y" title="https://github.com/x/y">the docs</a>')
    expect(out).toContain('<pre class="md-code"><code>basalt serve</code></pre>')
  })

  it('links bare URLs, as GitHub does', () => {
    expect(html('Fixed in https://github.com/x/y/pull/1')).toContain('<a href="https://github.com/x/y/pull/1"')
  })

  it('never interprets HTML from the notes', () => {
    const out = html('Hi <img src=x onerror="alert(1)"> there\n\n<script>alert(2)</script>\n\n<b>bold?</b>')
    expect(out).not.toMatch(/<img|<script|<b>/)
    expect(out).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
    expect(out).toContain('&lt;script&gt;alert(2)&lt;/script&gt;')
  })

  it('does not link anything but http and https', () => {
    const out = html('[click](javascript:alert(1)) [file](file:///C:/x) [ok](http://a.b)')
    expect(out).not.toContain('javascript:')
    expect(out).not.toContain('file:')
    expect(out).toContain('click')
    expect(out).toContain('<a href="http://a.b"')
  })

  it('shows images as links to them', () => {
    const out = html('![chart](https://x/y.png)')
    expect(out).not.toContain('<img')
    expect(out).toContain('<a href="https://x/y.png" title="https://x/y.png">chart</a>')
  })

  it('renders tables and task lists', () => {
    expect(html('| a | b |\n|---|---|\n| 1 | 2 |')).toContain('<td>1</td><td>2</td>')
    expect(html('- [x] done\n- [ ] open')).toMatch(/☑ .*done.*☐ .*open/s)
  })
})
