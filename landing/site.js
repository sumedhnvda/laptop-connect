const icons = {
  Star: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star" aria-hidden="true"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"></path></svg>',
  List: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-list" aria-hidden="true"><path d="M3 5h.01"></path><path d="M3 12h.01"></path><path d="M3 19h.01"></path><path d="M8 5h13"></path><path d="M8 12h13"></path><path d="M8 19h13"></path></svg>',
  LayoutGrid:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-layout-grid" aria-hidden="true"><rect width="7" height="7" x="3" y="3" rx="1"></rect><rect width="7" height="7" x="14" y="3" rx="1"></rect><rect width="7" height="7" x="14" y="14" rx="1"></rect><rect width="7" height="7" x="3" y="14" rx="1"></rect></svg>',
  Folder:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-folder" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"></path></svg>',
  FileText:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-file-text" aria-hidden="true"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"></path><path d="M14 2v5a1 1 0 0 0 1 1h5"></path><path d="M10 9H8"></path><path d="M16 13H8"></path><path d="M16 17H8"></path></svg>',
  Image:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-image" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"></rect><circle cx="9" cy="9" r="2"></circle><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"></path></svg>',
  FileSpreadsheet:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-file-spreadsheet" aria-hidden="true"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"></path><path d="M14 2v5a1 1 0 0 0 1 1h5"></path><path d="M8 13h2"></path><path d="M14 13h2"></path><path d="M8 17h2"></path><path d="M14 17h2"></path></svg>',
  FileCode:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-file-code" aria-hidden="true"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"></path><path d="M14 2v5a1 1 0 0 0 1 1h5"></path><path d="M10 12.5 8 15l2 2.5"></path><path d="m14 12.5 2 2.5-2 2.5"></path></svg>',
  Laptop:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-laptop" aria-hidden="true"><path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z"></path><path d="M20.054 15.987H3.946"></path></svg>',
  Server:
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-server" aria-hidden="true"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"></rect><rect width="20" height="8" x="2" y="14" rx="2" ry="2"></rect><line x1="6" x2="6.01" y1="6" y2="6"></line><line x1="6" x2="6.01" y1="18" y2="18"></line></svg>',
}
const $ = (id) => document.getElementById(id)
function menu(open) {
  $('menu').setAttribute('aria-expanded', open)
  $('nav').classList.toggle('active', open)
}
$('menu').onclick = () => menu(!$('nav').classList.contains('active'))
document.addEventListener('click', (e) => {
  if (!e.target.closest('#menu')) menu(false)
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') menu(false)
})
const groups = [...document.querySelectorAll('#catalog details')]
const expanded = () => groups.every((x) => x.open)
function sync() {
  $('expand').textContent = expanded() ? 'Collapse all features' : 'Expand all features'
}
groups.forEach((d) => (d.ontoggle = sync))
$('expand').onclick = () => {
  const target = !expanded()
  groups.forEach((x) => (x.open = target))
  sync()
}

const art = (night = false) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 440"><rect width="640" height="440" fill="${night ? '#24396b' : '#9cdfff'}"/><circle cx="445" cy="130" r="68" fill="${night ? '#f3f6f7' : '#ffedb4'}"/><path fill="#617cb7" d="M0 280 160 110 330 271 490 202 640 255V440H0Z"/><path fill="white" d="m83 192 77-82 66 62-43-12-13 21-26-13Z"/><path fill="#164992" d="M0 229Q135 211 296 300T640 222V440H0Z"/><path fill="${night ? '#5974b9' : '#4ebfcd'}" d="M0 322H640V440H0Z"/><path fill="#fff" opacity=".48" d="M353 345h154l-94 4ZM370 365h177l-70 6ZM100 395h190l-48 4Z"/><path fill="#10375d" d="M0 315 145 364 300 440H0ZM640 299 490 371 405 440H640Z"/></svg>`
const folders = [
  [
    'Pictures',
    0,
    [
      ['Alpine lake.svg', art()],
      ['Blue hour.svg', art(true)],
    ],
  ],
  [
    'Documents',
    0,
    [
      [
        'Trip plan.md',
        '# Alpine weekend\n\nFriday • Train to the mountains\nSaturday • Hike to the lake\nSunday • Bakery and train home',
      ],
      ['Packing list.txt', 'Camera, rain jacket, water bottle, trail map and spare batteries.'],
    ],
  ],
  [
    'Backups',
    1,
    [
      ['Trip expenses.csv', 'Item,Cost\nTrain,42\nCabin,85\nFood,32'],
      ['August.svg', art(true)],
    ],
  ],
  [
    'Projects',
    1,
    [
      ['Gallery.html', '<h1>Mountain journal</h1>\n<p>Notes from the trail</p>'],
      ['Notes.md', '# Photo selects\n\nBlue hour at the lake for the cover.'],
    ],
  ],
]
const files = folders
  .flatMap(([dir, host, items]) => items.map(([name, text]) => ({ name, text, host, dir })))
  .concat([
    {
      name: 'Trip notes.txt',
      text: 'Catch the early train at 07:30.\nMeet at the station café.\nPack lunch for the hike.',
      host: 0,
    },
    { name: 'Budget.csv', text: 'Item,Estimate\nTravel,100\nFood,60\nAccommodation,120', host: 0 },
    {
      name: 'Readme.md',
      text: '# Home server\n\nThis is a sample library. Search for "trip" to find related files on both devices.',
      host: 1,
    },
    { name: 'Lake trail.svg', text: art(), host: 1 },
  ])
const stars = new Set()
let folder = '',
  starOnly = false,
  grid = false
const host = $('host'),
  query = $('query')
const el = (tag, cls = '', text = '') => {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
function icon(name) {
  const t = document.createElement('template')
  t.innerHTML = icons[name]
  return t.content.firstChild
}
function preview(file) {
  $('title').textContent = file.name
  const svg = file.name.endsWith('.svg')
  const url = URL.createObjectURL(new Blob([file.text], { type: svg ? 'image/svg+xml' : 'text/plain' }))
  $('save').href = url
  $('save').download = file.name
  if (svg) {
    const img = new Image()
    img.src = url
    img.alt = file.name
    $('content').replaceChildren(img)
  } else $('content').textContent = file.text
  $('preview').onclose = () => URL.revokeObjectURL(url)
  $('preview').showModal()
}
function root() {
  folder = ''
  query.value = ''
  starOnly = false
  render()
}
function render() {
  const q = query.value.trim().toLowerCase(),
    current = host.selectedIndex
  const all = starOnly || q
  $('starred').setAttribute('aria-pressed', starOnly)
  $('view').setAttribute('aria-label', grid ? 'Switch to list' : 'Switch to grid')
  $('view').replaceChildren(icon(grid ? 'List' : 'LayoutGrid'))
  const path = $('path'),
    list = $('files')
  path.replaceChildren()
  if (all || folder) {
    const home = el('button', '', 'Home')
    home.onclick = root
    path.append(home, ' / ')
  }
  path.append(q ? 'Search results' : starOnly ? 'Starred' : folder || 'Home')
  list.replaceChildren()
  list.classList.toggle('grid', grid)
  list.scrollTop = 0
  const dirs = folders
    .filter(([name, h]) => !starOnly && (q ? name.toLowerCase().includes(q) : !folder && h === current))
    .map(([name, h, children]) => ({ name, host: h, count: children.length }))
  const entries = files.filter((f) =>
    starOnly
      ? stars.has(f)
      : q
        ? f.name.toLowerCase().includes(q)
        : f.host === current && (f.dir || '') === folder,
  )
  for (const f of [...dirs, ...entries]) {
    const row = el('div', 'row'),
      item = el('button', 'item')
    const type = f.count
      ? 'Folder'
      : f.name.endsWith('.svg')
        ? 'Image'
        : f.name.endsWith('.csv')
          ? 'FileSpreadsheet'
          : f.name.endsWith('.html')
            ? 'FileCode'
            : 'FileText'
    const label = el('span', '', f.name)
    label.append(
      el(
        'small',
        '',
        all ? host.options[f.host].text : f.count ? f.count + ' items' : new Blob([f.text]).size + ' bytes',
      ),
    )
    item.append(icon(type), label)
    item.onclick = () => {
      if (f.count) {
        folder = f.name
        host.selectedIndex = f.host
        query.value = ''
        render()
      } else preview(f)
    }
    row.append(item)
    if (!f.count) {
      const fav = el('button', 'icon')
      const mark = () => {
        fav.setAttribute('aria-pressed', stars.has(f))
        fav.setAttribute('aria-label', (stars.has(f) ? 'Unstar ' : 'Star ') + f.name)
      }
      fav.append(icon('Star'))
      mark()
      fav.onclick = () => {
        if (stars.has(f)) stars.delete(f)
        else stars.add(f)
        if (starOnly) render()
        else mark()
      }
      row.append(fav)
    }
    list.append(row)
  }
  if (!list.children.length)
    list.append(el('p', '', starOnly ? 'Star a file to find it here.' : 'No matches. Try “trip”.'))
}
query.oninput = () => {
  starOnly = false
  folder = ''
  render()
}
host.onchange = root
$('view').onclick = () => {
  grid = !grid
  render()
}
$('starred').onclick = () => {
  starOnly = !starOnly
  folder = ''
  query.value = ''
  render()
}
render()

const distros = {
  ubuntu: {
    note: 'Ubuntu 22.04+, Debian 12+, Linux Mint, Pop!_OS. Auto-detects GTK or zenity.',
    cmd: 'sudo apt update && sudo apt install -y nodejs npm python3 curl zenity',
  },
  fedora: {
    note: 'Fedora Workstation, Silverblue, KDE Spin. Uses native GTK 4 or kdialog.',
    cmd: 'sudo dnf install -y nodejs npm python3 python3-gobject gtk4 curl',
  },
  arch: {
    note: 'Arch Linux, EndeavourOS, Manjaro. Uses GTK, zenity, or kdialog.',
    cmd: 'sudo pacman -S --needed nodejs npm python curl zenity',
  },
  opensuse: {
    note: 'openSUSE Tumbleweed and Leap. Uses GTK, kdialog, or zenity.',
    cmd: 'sudo zypper install -y nodejs22 npm22 python3 curl zenity',
  },
  other: {
    note: 'Any Linux x86-64 desktop (NixOS, Void, Gentoo, Alpine). Works with or without systemd.',
    cmd: '# Ensure Node.js 22.14+, npm, Python 3, and curl are installed',
  },
}
const distroTabs = [...document.querySelectorAll('#distros [role="tab"]')]
distroTabs.forEach((btn) => {
  btn.onclick = () => {
    const d = distros[btn.dataset.distro]
    if (!d) return
    distroTabs.forEach((b) => b.setAttribute('aria-selected', b === btn))
    $('distroNote').textContent = d.note
    $('distroDeps').textContent = d.cmd
  }
})
document.querySelectorAll('.copybtn').forEach((btn) => {
  btn.onclick = async () => {
    const target = $(btn.dataset.copy)
    if (!target) return
    try {
      await navigator.clipboard.writeText(target.textContent.trim())
      btn.textContent = 'Copied'
      setTimeout(() => (btn.textContent = 'Copy'), 1400)
    } catch {}
  }
})

const tasks = {
  repeatSearch: [
    'Follow-up filename search',
    'Five rounds of 30 different queries after the initial scan.',
    1.1105,
    99.8165,
  ],
  firstSearch: [
    'First filename search',
    'Five searches, each after restarting both services.',
    13.3061,
    102.0791,
  ],
  listFolder: [
    'List a folder',
    '150 folder listings, each with 150 files, after searching the library.',
    1.229,
    2.2223,
  ],
}
const metrics = document.querySelectorAll('.metrics button')
for (const button of metrics) {
  button.onclick = () => {
    const [title, detail, ours, theirs] = tasks[button.dataset.task]
    for (const item of metrics) item.setAttribute('aria-pressed', item === button)
    $('task-name').textContent = title
    $('task-detail').textContent = detail
    $('our-time').textContent = ours.toFixed(2) + ' ms'
    $('their-time').textContent = theirs.toFixed(2) + ' ms'
    $('our-bar').style.width = (100 * ours) / theirs + '%'
  }
}
const film = $('film')
const player = film.querySelector('video')
$('watch').onclick = (event) => {
  if (!film.showModal || event.ctrlKey || event.metaKey || event.shiftKey) return
  event.preventDefault()
  film.showModal()
  player.play().catch(() => {})
}
film.onclose = () => {
  player.pause()
  player.currentTime = 0
}
film.addEventListener('click', (event) => {
  if (event.target === film) film.close()
})
