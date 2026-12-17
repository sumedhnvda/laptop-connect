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
function SheetPage({ doc, number, width, measure, fail }) {
  const canvas = useRef()
  useEffect(() => {
    let render,
      active = true
    const draw = async () => {
      const sheet = await doc.getPage(number)
      if (!active) return
      const natural = sheet.getViewport({ scale: 1 })
      const view = sheet.getViewport({ scale: width / natural.width })
      measure(number, natural.height / natural.width)
      const ratio = Math.min(
        2,
        devicePixelRatio,
        Math.sqrt(4700000 / (view.width * view.height)),
        8192 / Math.max(view.width, view.height),
      )
      const c = canvas.current
      c.width = Math.max(1, Math.round(view.width * ratio))
      c.height = Math.max(1, Math.round(view.height * ratio))
      render = sheet.render({
        canvasContext: c.getContext('2d'),
        viewport: view,
        transform: [ratio, 0, 0, ratio, 0, 0],
      })
      await render.promise
    }
    draw().catch((e) => {
      if (active && e.name !== 'RenderingCancelledException') fail(true)
    })
    return () => {
      active = false
      render?.cancel()
    }
  }, [doc, number, width])
  return <canvas aria-label={'Page ' + number} ref={canvas} />
}
function Pages({ doc, fail }) {
  const frame = useRef()
  const [size, resize] = useState(0),
    [factor, zoom] = useState(1),
    [page, select] = useState(1)
  const ratios = useRef(new Map()),
    [revision, refresh] = useState(0)
  const jump = useRef(null)
  const [scroll, track] = useState({ top: 0, height: 0 })
  const width = Math.floor(Math.min(1100, Math.max(1, size - 10)) * factor)
  function measure(index, ratio) {
    if (ratios.current.get(index) === ratio) return
    ratios.current.set(index, ratio)
    refresh((v) => v + 1)
  }
  const layout = React.useMemo(() => {
    const offsets = [0],
      fallback = ratios.current.get(1) || 1.414
    for (let i = 1; i <= doc.numPages; i++)
      offsets.push(offsets[i - 1] + Math.round(width * (ratios.current.get(i) || fallback)) + 8)
    return offsets
  }, [width, doc, revision])
  const height = layout[doc.numPages] - 8
  const shift = Math.max(0, Math.floor((scroll.height - height) / 2))
  function at(y) {
    let lo = 1,
      hi = doc.numPages
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (layout[mid] <= y) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  function update() {
    const box = frame.current
    const top = box.scrollTop
    track({ top, height: box.clientHeight })
    select(at(top + box.clientHeight * 0.38))
  }
  React.useLayoutEffect(() => {
    const box = frame.current
    const observer = new ResizeObserver(() => {
      resize(box.clientWidth)
      track({ top: box.scrollTop, height: box.clientHeight })
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  React.useLayoutEffect(() => {
    const box = frame.current
    if (jump.current) {
      box.scrollTo(Math.max(0, (width - box.clientWidth) / 2), layout[jump.current - 1])
      jump.current = null
    }
    update()
  }, [layout])
  function change(v) {
    jump.current = page
    zoom(v)
  }
  function go(n) {
    frame.current.scrollTo(0, layout[n - 1])
  }
  const start = Math.max(1, at(scroll.top) - 1),
    end = Math.min(doc.numPages, at(scroll.top + scroll.height) + 1)
  return (
    <div className="continuousPdf">
      <div className="pageScroll" ref={frame} onScroll={update}>
        <div className="pageStack" style={{ width, height, marginTop: shift }}>
          {size > 0 &&
            Array.from({ length: end - start + 1 }, (_, i) => {
              const n = start + i
              return (
                <div
                  key={n}
                  className="paper"
                  style={{ top: layout[n - 1], height: layout[n] - layout[n - 1] - 8 }}
                >
                  <SheetPage doc={doc} number={n} width={width} measure={measure} fail={fail} />
                </div>
              )
            })}
        </div>
      </div>
      <div className="readingBar">
        {doc.numPages > 1 && (
          <IconBtn label="Previous page" disabled={page === 1} onClick={() => go(page - 1)}>
            <ChevronLeft size={18} />
          </IconBtn>
        )}
        <span>
          {page} / {doc.numPages}
        </span>
        {doc.numPages > 1 && (
          <IconBtn label="Next page" disabled={page === doc.numPages} onClick={() => go(page + 1)}>
            <ChevronRight size={18} />
          </IconBtn>
        )}
        <i />
        <IconBtn label="Zoom out" disabled={factor <= 1} onClick={() => change(factor - 0.25)}>
          <ZoomOut size={18} />
        </IconBtn>
        <button aria-label="Fit width" title="Fit width" onClick={() => change(1)}>
          {Math.round(factor * 100)}%
        </button>
        <IconBtn label="Zoom in" disabled={factor >= 3} onClick={() => change(factor + 0.25)}>
          <ZoomIn size={18} />
        </IconBtn>
      </div>
    </div>
  )
}
function PDF({ item }) {
  const [doc, setDoc] = useState(),
    [error, warn] = useState(false)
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
  if (error) return <Fallback item={item} reason="This PDF could not be displayed" />
  if (!doc) return <Loading />
  return <Pages doc={doc} fail={warn} />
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
    <div className={'viewer viewing-' + type} role="dialog" aria-label={item.name}>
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
