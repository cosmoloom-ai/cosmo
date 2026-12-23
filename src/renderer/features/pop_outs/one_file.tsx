import { useEffect } from 'react'
import type { PageProps } from '../../app/pages'
import { PageHead } from '../../app/page_head'
import { onDocMoved } from '../code/doc'
import { FileView } from '../code/file_view'
import { nameOf } from '../code/kinds'
import { renameOwn } from './pop_outs'

/** One file in a window of its own. */
export default function OneFile({ workspace: { root }, page: { file = '', line } }: PageProps<'code'>) {
  useEffect(() => onDocMoved((at, from, to) => {
    if (at === root && from === file) renameOwn({ place: 'code', file: to })
  }), [root, file])
  return (
    <>
      <PageHead title={nameOf(file)} />
      <FileView root={root} file={file} line={line} focus />
    </>
  )
}
