import Gallery from './media'
import React, { useEffect, useState, useRef } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  Download,
  WrapText,
  FileQuestion,
  Headphones,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { ext, kind, IconBtn, Favorite, bytes, src, Loading } from './common'

function Fallback({ item, reason }) {
  return (
    <div className="center">
      <FileQuestion size={38} />
      <b>{reason || 'Preview unavailable for this format'}</b>
      <small>Open the original in a compatible app on your phone.</small>
      <a className="primary" download href={src(item, 'download')}>
        <Download />
        Download · {bytes(item.size)}
      </a>
    </div>
  )
}
function PDF({ item }) {
  const [doc, setDoc] = useState(),
    [error, warn] = useState(false),
    [page, show] = useState(1),
    [factor, zoom] = useState(1)
  const frame = useRef(),
    canvas = useRef()
  useEffect(() => {
    let active = true,
      task
    import('/pdf.min.mjs')
      .then((pdf) => {
        if (!active) return
        pdf.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'
        task = pdf.getDocument({
          url: src(item),
          wasmUrl: '/',
          standardFontDataUrl: '/',
          cMapUrl: '/',
          cMapPacked: true,
          disableAutoFetch: true,
          disableStream: true,
          rangeChunkSize: 256 * 1024,
          isEvalSupported: false,
        })
        task.onPassword = () => {
          warn(true)
          task.destroy()
        }
        return task.promise.then((d) => active && setDoc(d))
      })
      .catch(() => active && warn(true))
    return () => {
      active = false
      task?.destroy()
    }
  }, [])
  useEffect(() => {
    if (!doc || !frame.current) return
    let task,
      seq = 0
    const draw = async () => {
      const id = ++seq
      task?.cancel()
      try {
        const p = await doc.getPage(page)
        if (id !== seq) return
        const w = Math.min(1000, frame.current.clientWidth - 24) * factor
        const scale = w / p.getViewport({ scale: 1 }).width
        const view = p.getViewport({ scale })
        const ratio = Math.min(2, devicePixelRatio, Math.sqrt(8000000 / (view.width * view.height)))
        const c = canvas.current
        c.width = view.width * ratio
        c.height = view.height * ratio
        c.style.width = w + 'px'
        task = p.render({
          canvasContext: c.getContext('2d'),
          viewport: view,
          transform: [ratio, 0, 0, ratio, 0, 0],
        })
        await task.promise
      } catch (e) {
        if (id === seq && e.name !== 'RenderingCancelledException') warn(true)
      }
    }
    frame.current.scrollTo(0, 0)
    const observer = new ResizeObserver(draw)
    observer.observe(frame.current)
    return () => {
      seq++
      observer.disconnect()
      task?.cancel()
    }
  }, [doc, page, factor])
  if (error) return <Fallback item={item} reason="This PDF could not be displayed" />
  if (!doc) return <Loading />
  return (
    <div className="pdfviewer">
      <div ref={frame}>
        <canvas ref={canvas} />
      </div>
      <footer>
        <IconBtn label="Previous page" disabled={page === 1} onClick={() => show(page - 1)}>
          <ChevronLeft />
        </IconBtn>
        <span>
          {page} / {doc.numPages}
        </span>
        <IconBtn label="Next page" disabled={page >= doc.numPages} onClick={() => show(page + 1)}>
          <ChevronRight />
        </IconBtn>
        <IconBtn label="Zoom out" disabled={factor <= 1} onClick={() => zoom(factor - 0.5)}>
          <ZoomOut size={20} />
        </IconBtn>
        <IconBtn label="Zoom in" disabled={factor >= 3} onClick={() => zoom(factor + 0.5)}>
          <ZoomIn size={20} />
        </IconBtn>
      </footer>
    </div>
  )
}
function Table({ data }) {
  const [sheet, select] = useState(0),
    [rows, count] = useState(150)
  const current = data[sheet]?.data || []
  return (
    <div className="table">
      <footer>
        {data.length > 1 && (
          <select aria-label="Sheet" value={sheet} onChange={(e) => select(+e.target.value)}>
            {data.map((v, i) => (
              <option value={i} key={i}>
                {v.sheet}
              </option>
            ))}
          </select>
        )}
        {current.length} rows
      </footer>
      <table>
        <tbody>
          {current.slice(0, rows).map((row, i) => (
            <tr key={i}>
              <th>{i + 1}</th>
              {row.map((v, j) => (
                <td key={j}>{String(v ?? '')}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows < current.length && (
        <button className="light" onClick={() => count(rows + 150)}>
          More rows
        </button>
      )}
    </div>
  )
}
function Text({ item }) {
  const [content, set] = useState(null),
    [wrap, toggle] = useState(true),
    [truncated, cut] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    async function read() {
      const format = ext(item.name),
        office = ['docx', 'xlsx'].includes(format)
      if (office && item.size > 16000000) throw Error()
      const short = !office && item.size > 512 * 1024
      const r = await fetch(src(item), {
        signal: controller.signal,
        headers: short ? { Range: 'bytes=0-524287' } : {},
      })
      if (!r.ok) throw Error()
      cut(short)
      if (format === 'xlsx') {
        const xlsx = await import('read-excel-file/browser')
        return <Table data={await xlsx.default(await r.blob())} />
      }
      if (format === 'docx') {
        const mammoth = await import('mammoth/mammoth.browser.js')
        const result = await mammoth.default.extractRawText({ arrayBuffer: await r.arrayBuffer() })
        return <article className="plaintext">{result.value}</article>
      }
      const text = await r.text()
      if (text.includes('\0') || text.slice(0, 500).includes('�')) throw Error()
      if (['csv', 'tsv'].includes(format)) {
        const papa = await import('papaparse')
        return (
          <Table
            data={[
              {
                data: papa.default.parse(text, {
                  skipEmptyLines: true,
                  delimiter: format === 'tsv' ? '\t' : ',',
                }).data,
              },
            ]}
          />
        )
      }
      if (kind(item) === 'book' && text.length <= 200000) {
        const [{ default: Markdown }, { default: gfm }] = await Promise.all([
          import('react-markdown'),
          import('remark-gfm'),
        ])
        return (
          <article>
            <Markdown
              remarkPlugins={[gfm]}
              components={{
                img: ({ alt }) => <i>{alt || 'Embedded image'}</i>,
                a: ({ children }) => <span className="link">{children}</span>,
              }}
            >
              {text}
            </Markdown>
          </article>
        )
      }
      if (kind(item) === 'code' && text.length < 150000) {
        const { default: hl } = await import('highlight.js/lib/common')
        if (hl.getLanguage(format))
          return <pre dangerouslySetInnerHTML={{ __html: hl.highlight(text, { language: format }).value }} />
      }
      return <pre>{text}</pre>
    }
    read()
      .then((v) => set(v))
      .catch(() => {
        if (!controller.signal.aborted) set(<Fallback item={item} />)
      })
    return () => controller.abort()
  }, [])
  if (!content) return <Loading />
  return (
    <div className={'reader ' + (wrap ? 'wrap' : '')}>
      {(content.type === 'pre' || truncated) && (
        <footer>
          {truncated ? 'First 512 KB · Download for full file' : 'Text preview'}
          {content.type === 'pre' && (
            <IconBtn label="Toggle word wrap" aria-pressed={wrap} onClick={() => toggle(!wrap)}>
              <WrapText size={18} />
            </IconBtn>
          )}
        </footer>
      )}
      {content}
    </div>
  )
}
export default function Viewer({ item, close, starred, star, gallery, choose }) {
  const type = kind(item),
    url = src(item)
  const [bad, fail] = useState(false)
  useEffect(() => {
    const escape = (e) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', escape)
    document.body.classList.add('locked')
    return () => {
      document.body.classList.remove('locked')
      window.removeEventListener('keydown', escape)
    }
  }, [])
  return (
    <div className="viewer" role="dialog" aria-label={item.name}>
      <header>
        <IconBtn label="Back to files" onClick={close}>
          <ArrowLeft />
        </IconBtn>
        <div>
          <b>{item.name}</b>
          <small>{bytes(item.size)}</small>
        </div>
        <Favorite active={starred} click={star} />
        <a className="icon" aria-label="Download original" download href={src(item, 'download')}>
          <Download size={21} />
        </a>
      </header>
      {bad ? (
        <Fallback item={item} />
      ) : type === 'pdf' ? (
        <PDF item={item} />
      ) : type === 'video' || type === 'image' ? (
        <Gallery item={item} items={gallery} choose={choose} />
      ) : type === 'audio' ? (
        <div className="media">
          <Headphones size={66} />
          <b>{item.name}</b>
          <audio controls src={url} onError={() => fail(true)} />
        </div>
      ) : ['archive', 'slides'].includes(type) ? (
        <Fallback item={item} />
      ) : (
        <Text item={item} />
      )}
    </div>
  )
}
