import { memo, useState, type ReactNode } from 'react';
import { marked, type Token, type Tokens } from 'marked';

export function highlight(text: string, needle: string) {
  if (!needle) return text;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  return index < 0 ? (
    text
  ) : (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + needle.length)}</mark>
      {text.slice(index + needle.length)}
    </>
  );
}

export function safeThreadUrl(href: string) {
  if (/^codex:\/\/threads\/[a-f0-9-]{36}$/i.test(href)) return href;
  if (!/^https?:\/\//i.test(href)) return;
  try {
    const url = new URL(href);
    if (!url.username && !url.password) return url.href;
  } catch {
    /* render the label as text */
  }
}
function CodeBlock({ text, language, needle }: { text: string; language?: string; needle: string }) {
  const [copy, setCopy] = useState('Copy');
  return (
    <div className="ct-code">
      <div>
        {language || 'Code'}
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopy('Copied');
            } catch {
              setCopy('Select code to copy');
            }
            setTimeout(() => setCopy('Copy'), 2000);
          }}
        >
          {copy}
        </button>
      </div>
      <pre>
        <code>{highlight(text, needle)}</code>
      </pre>
    </div>
  );
}

// Parse only. The rendered elements and destinations are allow-listed here.
// Never inject HTML or auto-fetch remote images from private messages.
function render(tokens: Token[], needle: string, level = 0): ReactNode {
  const next = (list: Token[] | undefined) => (list && level < 32 ? render(list, needle, level + 1) : null);
  return tokens.map((token, k) => {
    switch (token.type) {
      case 'paragraph':
        return <p key={k}>{next(token.tokens)}</p>;
      case 'heading':
        return (
          <div key={k} role="heading" aria-level={token.depth} className="ct-heading">
            {next(token.tokens)}
          </div>
        );
      case 'hr':
        return <hr key={k} />;
      case 'blockquote':
        return <blockquote key={k}>{next(token.tokens)}</blockquote>;
      case 'br':
        return <br key={k} />;
      case 'list': {
        const Tag = token.ordered ? 'ol' : 'ul';
        return (
          <Tag key={k} start={token.start || undefined}>
            {(token.items as Tokens.ListItem[]).map((it, i) => (
              <li key={i}>{next(it.tokens)}</li>
            ))}
          </Tag>
        );
      }
      case 'checkbox':
        return <span key={k}>{token.checked ? '☑ ' : '☐ '}</span>;
      case 'table': {
        const cells = (row: Tokens.TableCell[]) =>
          row.map((cell, i) => {
            const Cell = cell.header ? 'th' : 'td';
            return (
              <Cell key={i} style={{ textAlign: cell.align ?? 'left' }}>
                {next(cell.tokens)}
              </Cell>
            );
          });
        return (
          <div key={k} className="ct-table">
            <table>
              <thead>
                <tr>{cells(token.header)}</tr>
              </thead>
              <tbody>
                {(token.rows as Tokens.TableCell[][]).map((row, i) => (
                  <tr key={i}>{cells(row)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case 'code':
        return <CodeBlock key={k} text={token.text} language={token.lang?.split(/\s/)[0]} needle={needle} />;
      case 'codespan':
        return <code key={k}>{highlight(token.text, needle)}</code>;
      case 'strong':
        return <strong key={k}>{next(token.tokens)}</strong>;
      case 'del':
        return <del key={k}>{next(token.tokens)}</del>;
      case 'em':
        return <em key={k}>{next(token.tokens)}</em>;
      case 'link':
      case 'image': {
        const href = safeThreadUrl(token.href);
        const label = next(token.tokens) || token.text || 'Attachment';
        return href ? (
          <a key={k} href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            {label}
          </a>
        ) : (
          <span key={k}>{label}</span>
        );
      }
      case 'html':
        return <span key={k}>{highlight(token.raw, needle)}</span>;
      case 'text':
      case 'escape':
        return (
          <span key={k}>{'tokens' in token && token.tokens ? next(token.tokens) : highlight(token.text, needle)}</span>
        );
      default:
        return null;
    }
  });
}

export const ThreadRichText = memo(function ThreadRichText({ text, needle }: { text: string; needle: string }) {
  if (!text) return null;
  try {
    return <div className="ct-prose">{render(marked.lexer(text, { gfm: true, breaks: true }), needle)}</div>;
  } catch {
    return <div className="ct-prose">{highlight(text, needle)}</div>;
  }
});
