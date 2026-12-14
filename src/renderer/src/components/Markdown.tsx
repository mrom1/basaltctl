import { Fragment, type ReactNode } from 'react'
import { marked, type Token, type Tokens } from 'marked'

// Release notes from GitHub, as Markdown. Only marked's parser is used: the tokens become React elements
// here, so nothing from the notes is ever inserted as HTML. Raw HTML in them shows as text, images as
// their links, and links open in the browser (http and https only).

const safeUrl = (href: string): string | null => (/^https?:\/\//i.test(href) ? href : null)

function Link({ href, children }: { href: string; children: ReactNode }): React.JSX.Element {
  const url = safeUrl(href)
  if (!url) return <>{children}</>
  return (
    <a href={url} title={url} onClick={(e) => {
      e.preventDefault()
      void window.api.openExternal(url)
    }}>{children}</a>
  )
}

function inline(tokens: Token[] | undefined): ReactNode {
  return tokens?.map((t, i) => <Fragment key={i}>{inlineToken(t)}</Fragment>)
}

function inlineToken(t: Token): ReactNode {
  switch (t.type) {
    case 'strong': return <strong>{inline((t as Tokens.Strong).tokens)}</strong>
    case 'em': return <em>{inline((t as Tokens.Em).tokens)}</em>
    case 'del': return <del>{inline((t as Tokens.Del).tokens)}</del>
    case 'codespan': return <code>{(t as Tokens.Codespan).text}</code>
    case 'br': return <br />
    case 'link': return <Link href={(t as Tokens.Link).href}>{inline((t as Tokens.Link).tokens)}</Link>
    case 'image': {
      const img = t as Tokens.Image
      return <Link href={img.href}>{img.text || img.href}</Link>
    }
    case 'text': {
      const tx = t as Tokens.Text
      return tx.tokens ? inline(tx.tokens) : tx.text
    }
    case 'escape': return (t as Tokens.Escape).text
    // Raw HTML is shown as written, never interpreted.
    default: return 'raw' in t ? String(t.raw) : null
  }
}

function block(t: Token, key: number): ReactNode {
  switch (t.type) {
    case 'space': return null
    case 'heading': {
      const h = t as Tokens.Heading
      // Notes start at h2 or h3 inside a page that already has its headings: all levels become small headings.
      return <div key={key} className={`md-h md-h${Math.min(h.depth, 4)}`}>{inline(h.tokens)}</div>
    }
    case 'paragraph': return <p key={key}>{inline((t as Tokens.Paragraph).tokens)}</p>
    case 'text': {
      const tx = t as Tokens.Text
      return <p key={key}>{tx.tokens ? inline(tx.tokens) : tx.text}</p>
    }
    case 'list': {
      const l = t as Tokens.List
      const items = l.items.map((item, i) => (
        <li key={i}>
          {item.task ? <span className="md-task">{item.checked ? '☑ ' : '☐ '}</span> : null}
          {item.tokens.map((c, j) => (c.type === 'text' ? <Fragment key={j}>{inlineToken(c)}</Fragment> : block(c, j)))}
        </li>
      ))
      return l.ordered ? <ol key={key} start={typeof l.start === 'number' ? l.start : undefined}>{items}</ol> : <ul key={key}>{items}</ul>
    }
    case 'code': return <pre key={key} className="md-code"><code>{(t as Tokens.Code).text}</code></pre>
    case 'blockquote': return <blockquote key={key}>{(t as Tokens.Blockquote).tokens.map(block)}</blockquote>
    case 'hr': return <hr key={key} />
    case 'table': {
      const tb = t as Tokens.Table
      return (
        <div key={key} className="md-table">
          <table className="table">
            <thead><tr>{tb.header.map((c, i) => <th key={i}>{inline(c.tokens)}</th>)}</tr></thead>
            <tbody>{tb.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{inline(c.tokens)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )
    }
    default: return 'raw' in t && String(t.raw).trim() ? <p key={key}>{String(t.raw)}</p> : null
  }
}

export function Markdown({ text, className }: { text: string; className?: string }): React.JSX.Element {
  const tokens = marked.lexer(text, { gfm: true })
  return <div className={`md${className ? ` ${className}` : ''}`}>{tokens.map(block)}</div>
}
