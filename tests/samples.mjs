import { mkdtemp, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { blocked } from '../files.mjs'
const safeTmp = () => (tmpdir().split('/').slice(1).some(blocked) ? '/tmp' : tmpdir())
export async function samples() {
  const root = await mkdtemp(path.join(safeTmp(), 'laptop-connect-'))
  for (const folder of [
    'Documents',
    'Downloads',
    'Work',
    'Desktop',
    'Pictures',
    'Videos',
    'Music',
    'Recordings',
    'Projects',
  ])
    await mkdir(root + '/' + folder)
  await writeFile(root + '/Documents/Outline.md', '# Document title\n\n**Formatted** Markdown text.')
  await writeFile(root + '/Documents/Code.js', 'const a = 42;\n')
  await writeFile(root + '/Documents/Expenses.csv', 'Name,Value\nApple,10\n')
  await writeFile(root + '/Documents/Archive.zip', 'test')
  await copyFile('dist/icon-512.png', root + '/Documents/Photo.png')
  const content = 'BT /F1 28 Tf 25 180 Td (Page preview) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 6 0 R 7 0 R] /Count 3 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 290 420] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
  ]
  objects.push(objects[2],objects[2])
  let pdf = '%PDF-1.4\n',
    index = 'xref\n0 8\n0000000000 65535 f \n'
  objects.forEach((o, i) => {
    index += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += i + 1 + ' 0 obj\n' + o + '\nendobj\n'
  })
  await writeFile(
    root + '/Documents/Reader.pdf',
    pdf + index + 'trailer\n<< /Root 1 0 R /Size 8 >>\nstartxref\n' + pdf.length + '\n%%EOF\n',
  )
  return root
}
